-- Magazine issue fixes, on top of cms_magazine_and_styles.
--
-- * Order: issues sort by year, then Spring, Summer, Fall, Winter. A Winter issue is the December issue of its
--   year (its reviews go live in mid December), so it comes last, not first.
-- * The two misspelled issues ("Fal 2023", "Winter 20222") fold into the real ones, and reviews carry the tidy
--   name (no trailing spaces) so the finder's Issue filter lists each issue once.
-- * Stories tagged with exactly one season and year ("Summer 2017") join that issue.
-- * Editors pick an issue rather than type one: cms_set_document_magazine_issue moves a story or review, records
--   a revision, and keeps a review's issue name in step. Renaming an issue renames it on its reviews.
-- * A new document that names an issue (spreadsheet import), or comes from a print PDF whose issue has a
--   magazine issue of the same name, is linked when it is created.
-- * The public list counts live stories as well as live ratings.

ALTER TABLE public.cms_magazine_issues
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_by text;

ALTER TABLE public.cms_document_revisions DROP CONSTRAINT IF EXISTS cms_document_revisions_reason_check;
ALTER TABLE public.cms_document_revisions ADD CONSTRAINT cms_document_revisions_reason_check
  CHECK (reason IN ('ingest', 'edit', 'publish', 'unpublish', 'issue'));

CREATE OR REPLACE FUNCTION public.cms_magazine_issue_sort_key(p_season text, p_year integer)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_year, 0) * 10 + CASE lower(coalesce(p_season, ''))
    WHEN 'spring' THEN 1 WHEN 'summer' THEN 2 WHEN 'fall' THEN 3 WHEN 'winter' THEN 4 ELSE 0 END
$$;

-- Tidy name, or null when the text is not a usable issue name.
CREATE OR REPLACE FUNCTION public.cms_magazine_issue_name(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE lower(v) WHEN 'fal 2023' THEN 'Fall 2023' WHEN 'winter 20222' THEN 'Winter 2022' ELSE
    CASE WHEN v ~* '^(spring|summer|fall|winter) (19|20)\d\d$' THEN initcap(split_part(v, ' ', 1)) || ' ' || split_part(v, ' ', 2) ELSE nullif(v, '') END END
  FROM (SELECT regexp_replace(btrim(coalesce(p_text, '')), '\s+', ' ', 'g') AS v) x
$$;

-- 1. Fold misspelled or untidy issues into the issue they mean, creating it when missing.
DO $$
DECLARE
  v_row record;
  v_target uuid;
  v_name text;
BEGIN
  FOR v_row IN SELECT id, brand, name FROM public.cms_magazine_issues WHERE public.cms_magazine_issue_name(name) IS DISTINCT FROM name LOOP
    v_name := public.cms_magazine_issue_name(v_row.name);
    IF v_name IS NULL THEN CONTINUE; END IF;
    SELECT id INTO v_target FROM public.cms_magazine_issues WHERE brand = v_row.brand AND lower(name) = lower(v_name) AND id <> v_row.id LIMIT 1;
    IF v_target IS NULL THEN
      UPDATE public.cms_magazine_issues SET name = v_name, slug = public.cms_slugify(v_name) WHERE id = v_row.id;
    ELSE
      UPDATE public.cms_documents SET magazine_issue_id = v_target WHERE magazine_issue_id = v_row.id;
      DELETE FROM public.cms_magazine_issues WHERE id = v_row.id;
    END IF;
  END LOOP;
END $$;

-- 2. Season, year and order from the name.
UPDATE public.cms_magazine_issues SET
  season = coalesce(initcap(lower((regexp_match(name, '^(spring|summer|fall|winter)\M', 'i'))[1])), season),
  year = coalesce(nullif((regexp_match(name, '\m((?:19|20)\d\d)$'))[1], '')::integer, year);
UPDATE public.cms_magazine_issues SET sort_key = public.cms_magazine_issue_sort_key(season, year)
WHERE sort_key IS DISTINCT FROM public.cms_magazine_issue_sort_key(season, year);

-- 3. Stories tagged with exactly one issue join it (creating the issue when only stories name it).
CREATE TEMP TABLE wa_story_issues AS
SELECT d.id, d.brand, public.cms_magazine_issue_name(min(btrim(t))) AS name
FROM public.cms_documents d
CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(d.metadata -> 'tags') = 'array' THEN d.metadata -> 'tags' ELSE '[]'::jsonb END) t
WHERE d.kind IN ('article', 'legacy_record') AND d.magazine_issue_id IS NULL
  AND btrim(t) ~* '^(spring|summer|fall|winter)\s+(19|20)\d\d$'
GROUP BY d.id, d.brand
HAVING count(DISTINCT lower(regexp_replace(btrim(t), '\s+', ' ', 'g'))) = 1;

INSERT INTO public.cms_magazine_issues (brand, name, slug, season, year, sort_key, updated_by)
SELECT DISTINCT s.brand, s.name, public.cms_slugify(s.name), split_part(s.name, ' ', 1), split_part(s.name, ' ', 2)::integer,
  public.cms_magazine_issue_sort_key(split_part(s.name, ' ', 1), split_part(s.name, ' ', 2)::integer), 'backfill:20261202170000'
FROM wa_story_issues s
WHERE NOT EXISTS (SELECT 1 FROM public.cms_magazine_issues i WHERE i.brand = s.brand AND lower(i.name) = lower(s.name))
ON CONFLICT (brand, slug) DO NOTHING;

UPDATE public.cms_documents d SET magazine_issue_id = i.id
FROM wa_story_issues s
JOIN public.cms_magazine_issues i ON i.brand = s.brand AND lower(i.name) = lower(s.name)
WHERE d.id = s.id AND d.magazine_issue_id IS NULL;

DROP TABLE wa_story_issues;

-- 4. Reviews carry their issue's exact name (no stray spaces or typos), so ratings.json and the finder agree.
UPDATE public.cms_documents d SET metadata = jsonb_set(d.metadata, '{rating,issue}', to_jsonb(i.name))
FROM public.cms_magazine_issues i
WHERE d.magazine_issue_id = i.id AND d.kind IN ('rating', 'product_review') AND jsonb_typeof(d.metadata -> 'rating') = 'object'
  AND (d.metadata #>> '{rating,issue}') IS DISTINCT FROM i.name;

-- 5. Link new documents that name an issue, or come from a print issue with a magazine issue of the same name.
CREATE OR REPLACE FUNCTION public.cms_link_magazine_issue_on_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_name text;
  v_issue public.cms_magazine_issues%ROWTYPE;
BEGIN
  IF NEW.magazine_issue_id IS NULL THEN
    v_name := public.cms_magazine_issue_name(NEW.metadata #>> '{rating,issue}');
    IF v_name IS NULL AND NEW.issue_uuid IS NOT NULL THEN
      SELECT public.cms_magazine_issue_name(issue_label) INTO v_name FROM public.issues WHERE id = NEW.issue_uuid;
    END IF;
    IF v_name IS NOT NULL THEN
      SELECT * INTO v_issue FROM public.cms_magazine_issues WHERE brand = NEW.brand AND lower(name) = lower(v_name) LIMIT 1;
      IF FOUND THEN NEW.magazine_issue_id := v_issue.id; END IF;
    END IF;
  ELSE
    SELECT * INTO v_issue FROM public.cms_magazine_issues WHERE id = NEW.magazine_issue_id;
  END IF;
  IF v_issue.id IS NOT NULL AND NEW.kind IN ('rating', 'product_review') AND jsonb_typeof(NEW.metadata -> 'rating') = 'object' THEN
    NEW.metadata := jsonb_set(NEW.metadata, '{rating,issue}', to_jsonb(v_issue.name));
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS cms_documents_link_magazine_issue ON public.cms_documents;
CREATE TRIGGER cms_documents_link_magazine_issue BEFORE INSERT ON public.cms_documents
  FOR EACH ROW EXECUTE FUNCTION public.cms_link_magazine_issue_on_insert();

-- 6. Move a document into an issue, or out of one (p_issue_id null).
CREATE OR REPLACE FUNCTION public.cms_set_document_magazine_issue(p_document_id uuid, p_expected_revision integer, p_issue_id uuid, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_doc public.cms_documents%ROWTYPE;
  v_issue public.cms_magazine_issues%ROWTYPE;
  v_metadata jsonb;
BEGIN
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An actor is required';
  END IF;
  SELECT * INTO v_doc FROM public.cms_documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Document not found';
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_doc.revision THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'revision_conflict: reload the document before saving';
  END IF;
  IF p_issue_id IS NOT NULL THEN
    SELECT * INTO v_issue FROM public.cms_magazine_issues WHERE id = p_issue_id;
    IF NOT FOUND OR v_issue.brand <> v_doc.brand THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Choose an issue of the same publication';
    END IF;
  END IF;
  IF v_doc.magazine_issue_id IS NOT DISTINCT FROM p_issue_id THEN
    RETURN to_jsonb(v_doc);
  END IF;
  v_metadata := v_doc.metadata;
  IF v_doc.kind IN ('rating', 'product_review') THEN
    IF jsonb_typeof(v_metadata -> 'rating') <> 'object' OR v_metadata -> 'rating' IS NULL THEN
      v_metadata := v_metadata || jsonb_build_object('rating', '{}'::jsonb);
    END IF;
    v_metadata := CASE WHEN p_issue_id IS NULL THEN v_metadata #- '{rating,issue}' ELSE jsonb_set(v_metadata, '{rating,issue}', to_jsonb(v_issue.name)) END;
  END IF;
  UPDATE public.cms_documents SET magazine_issue_id = p_issue_id, metadata = v_metadata,
    revision = revision + 1, updated_at = clock_timestamp()
  WHERE id = p_document_id RETURNING * INTO v_doc;
  INSERT INTO public.cms_document_revisions (document_id, revision, snapshot, actor, reason)
  VALUES (v_doc.id, v_doc.revision, to_jsonb(v_doc), p_actor, 'issue');
  RETURN to_jsonb(v_doc);
END $$;

-- 7. Create or edit an issue. A blank name with a season and year becomes "Spring 2027". Names are unique per
-- publication, ignoring case; image links are https or site paths, the digital edition https. A rename carries
-- the new name onto the issue's reviews.
CREATE OR REPLACE FUNCTION public.cms_save_magazine_issue(
  p_brand text, p_id uuid, p_name text, p_season text, p_year integer, p_on_sale date,
  p_cover text, p_blurb text, p_collage text, p_digital text, p_actor text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_row public.cms_magazine_issues%ROWTYPE;
  v_season text := nullif(initcap(lower(btrim(coalesce(p_season, '')))), '');
  v_name text;
  v_slug text;
  v_old text;
BEGIN
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An actor is required';
  END IF;
  IF p_brand NOT IN ('wa', 'ws', 'ca', 'mw') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Choose a supported publication';
  END IF;
  IF v_season IS NOT NULL AND v_season NOT IN ('Spring', 'Summer', 'Fall', 'Winter') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Season must be Spring, Summer, Fall or Winter';
  END IF;
  IF p_year IS NOT NULL AND p_year NOT BETWEEN 1900 AND 2100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Year must be between 1900 and 2100';
  END IF;
  v_name := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  IF v_name = '' AND v_season IS NOT NULL AND p_year IS NOT NULL THEN v_name := v_season || ' ' || p_year; END IF;
  IF length(v_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An issue needs a name, or a season and year';
  END IF;
  IF coalesce(p_cover, '') <> '' AND (p_cover !~ '^(https://|/)[^[:space:]]+$' OR length(p_cover) > 2000) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cover image must be an https link';
  END IF;
  IF coalesce(p_collage, '') <> '' AND (p_collage !~ '^(https://|/)[^[:space:]]+$' OR length(p_collage) > 2000) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The collage image must be an https link';
  END IF;
  IF coalesce(p_digital, '') <> '' AND (p_digital !~ '^https://[^[:space:]]+$' OR length(p_digital) > 2000) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The digital edition must be an https link';
  END IF;
  IF length(coalesce(p_blurb, '')) > 4000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Keep the blurb under 4,000 characters';
  END IF;
  v_slug := public.cms_slugify(v_name);
  IF EXISTS (SELECT 1 FROM public.cms_magazine_issues WHERE brand = p_brand AND (lower(name) = lower(v_name) OR slug = v_slug) AND id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'There is already an issue called ' || v_name;
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.cms_magazine_issues (brand, name, slug, season, year, sort_key, on_sale, cover_url, blurb, collage_url, digital_url, updated_at, updated_by)
    VALUES (p_brand, v_name, v_slug, v_season, p_year, public.cms_magazine_issue_sort_key(v_season, p_year), p_on_sale,
      coalesce(p_cover, ''), coalesce(p_blurb, ''), coalesce(p_collage, ''), coalesce(p_digital, ''), clock_timestamp(), p_actor)
    RETURNING * INTO v_row;
  ELSE
    SELECT name INTO v_old FROM public.cms_magazine_issues WHERE id = p_id AND brand = p_brand FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Issue not found';
    END IF;
    UPDATE public.cms_magazine_issues SET
      name = v_name, slug = v_slug, season = v_season, year = p_year, sort_key = public.cms_magazine_issue_sort_key(v_season, p_year),
      on_sale = p_on_sale, cover_url = coalesce(p_cover, ''), blurb = coalesce(p_blurb, ''), collage_url = coalesce(p_collage, ''),
      digital_url = coalesce(p_digital, ''), updated_at = clock_timestamp(), updated_by = p_actor
    WHERE id = p_id RETURNING * INTO v_row;
    IF v_old IS DISTINCT FROM v_name THEN
      UPDATE public.cms_documents SET metadata = jsonb_set(metadata, '{rating,issue}', to_jsonb(v_name))
      WHERE magazine_issue_id = p_id AND kind IN ('rating', 'product_review') AND jsonb_typeof(metadata -> 'rating') = 'object';
    END IF;
  END IF;
  RETURN to_jsonb(v_row);
END $$;

-- 8. Every issue of the given publications with its counts, newest first, for the CMS.
CREATE OR REPLACE FUNCTION public.cms_magazine_issue_summaries(p_brands text[])
RETURNS TABLE (id uuid, brand text, name text, slug text, season text, year integer, sort_key integer, on_sale date,
  cover_url text, blurb text, collage_url text, digital_url text, updated_at timestamptz, updated_by text,
  ratings bigint, stories bigint, live_ratings bigint, live_stories bigint, scheduled bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.id, i.brand, i.name, i.slug, i.season, i.year, i.sort_key, i.on_sale, i.cover_url, i.blurb, i.collage_url, i.digital_url,
    i.updated_at, i.updated_by,
    count(d.id) FILTER (WHERE d.kind IN ('rating', 'product_review')),
    count(d.id) FILTER (WHERE d.kind IN ('article', 'legacy_record')),
    count(d.id) FILTER (WHERE d.kind IN ('rating', 'product_review') AND d.publication_state = 'published' AND (d.published_at IS NULL OR d.published_at <= now())),
    count(d.id) FILTER (WHERE d.kind IN ('article', 'legacy_record') AND d.publication_state = 'published' AND (d.published_at IS NULL OR d.published_at <= now())),
    count(d.id) FILTER (WHERE d.publication_state = 'published' AND d.published_at > now())
  FROM public.cms_magazine_issues i
  LEFT JOIN public.cms_documents d ON d.magazine_issue_id = i.id
  WHERE i.brand = ANY (p_brands)
  GROUP BY i.id
  ORDER BY i.sort_key DESC, i.on_sale DESC NULLS LAST, i.name DESC
$$;

-- 9. The public list: issues with a live review or story, newest first.
DROP FUNCTION IF EXISTS public.cms_public_magazine_issues(text);
CREATE FUNCTION public.cms_public_magazine_issues(p_brand text)
RETURNS TABLE (id uuid, name text, slug text, season text, year integer, on_sale date, cover_url text, blurb text, collage_url text, digital_url text, ratings bigint, stories bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.id, i.name, i.slug, i.season, i.year, i.on_sale, i.cover_url, i.blurb, i.collage_url, i.digital_url,
    count(d.id) FILTER (WHERE d.kind IN ('rating', 'product_review')),
    count(d.id) FILTER (WHERE d.kind IN ('article', 'legacy_record'))
  FROM public.cms_magazine_issues i
  JOIN public.cms_documents d ON d.magazine_issue_id = i.id
  WHERE i.brand = p_brand
    AND d.kind IN ('rating', 'product_review', 'article', 'legacy_record')
    AND d.publication_state = 'published'
    AND (d.published_at IS NULL OR d.published_at <= now())
  GROUP BY i.id
  ORDER BY i.sort_key DESC, i.on_sale DESC NULLS LAST, i.name DESC
$$;

REVOKE ALL ON FUNCTION public.cms_magazine_issue_sort_key(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_magazine_issue_name(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_link_magazine_issue_on_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_set_document_magazine_issue(uuid, integer, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_magazine_issue_summaries(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_public_magazine_issues(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_magazine_issue_sort_key(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_magazine_issue_name(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_set_document_magazine_issue(uuid, integer, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_magazine_issue_summaries(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_public_magazine_issues(text) TO service_role;
