-- Reviews, glossary, directory and collection entries publish through the same checked step as stories
-- (2026-12-02). cms_publish_document refused every kind except article, legacy_record and page, so a rating
-- or a glossary entry could be saved and never put on the website. Those kinds now publish. A rating or product
-- review also needs a score from 0 to 100. The tasting note, or the entry text, is the body, same as a story's text.
--
-- cms_publish_issue publishes or schedules every document that belongs to one print issue and is not already on
-- the website. An item that still needs review, or that is missing its text or score, is left as it is and named in
-- the result. The issue's own intake status is left alone: that status is the PDF workflow, not the website.

CREATE OR REPLACE FUNCTION public.cms_publish_document(p_document_id uuid, p_expected_revision integer, p_publish_at timestamptz, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_doc public.cms_documents%ROWTYPE;
  v_missing text[] := '{}';
  v_text text;
  v_base text;
  v_slug text;
  v_n integer := 1;
  v_when timestamptz;
  v_legacy timestamptz;
  v_score text;
BEGIN
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An actor is required';
  END IF;
  SELECT * INTO v_doc FROM public.cms_documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Document not found';
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_doc.revision THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'revision_conflict: reload the document before publishing';
  END IF;
  IF v_doc.kind NOT IN ('article', 'legacy_record', 'page', 'rating', 'product_review', 'glossary_entry', 'directory_entry', 'collection_entry') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'This type cannot be published from the workspace';
  END IF;
  IF coalesce(v_doc.metadata #> '{review,required}' = 'true'::jsonb, false) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A document requiring review cannot be published';
  END IF;
  IF btrim(coalesce(v_doc.title, '')) = '' THEN v_missing := array_append(v_missing, 'a headline'); END IF;
  v_text := CASE
    WHEN v_doc.kind IN ('rating', 'product_review') THEN 'the tasting note'
    WHEN v_doc.kind IN ('glossary_entry', 'directory_entry', 'collection_entry') THEN 'the entry text'
    ELSE 'the story text'
  END;
  IF btrim(regexp_replace(coalesce(v_doc.body_html, ''), '<[^>]*>|&nbsp;', '', 'g')) = '' THEN v_missing := array_append(v_missing, v_text); END IF;
  IF v_doc.kind IN ('rating', 'product_review') THEN
    v_score := v_doc.metadata #>> '{rating,score}';
    IF v_score IS NULL OR v_score !~ '^[0-9]+$' OR v_score::integer > 100 THEN
      v_missing := array_append(v_missing, 'a score');
    END IF;
  END IF;
  IF array_length(v_missing, 1) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Before publishing, add ' || array_to_string(v_missing, ' and ');
  END IF;

  -- The address: an existing valid slug is kept exactly (migrated stories keep the old site's capitalization).
  -- Otherwise one is made from the slug or the headline. Unique within the brand, and never one that an old
  -- address already redirects to a different story.
  IF coalesce(v_doc.slug, '') ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' AND length(v_doc.slug) <= 200
     AND v_doc.slug !~* '\.(html?|js|mjs|json|css|xml|txt|png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|mov|pdf|woff2?|ttf|otf|map|zip)$' THEN
    v_base := v_doc.slug;
  ELSE
    v_base := left(btrim(public.cms_slugify(coalesce(nullif(btrim(v_doc.slug), ''), v_doc.title)), '-'), 120);
  END IF;
  IF v_base = '' THEN v_base := 'story-' || left(replace(v_doc.id::text, '-', ''), 8); END IF;
  v_slug := v_base;
  WHILE lower(v_slug) = ANY (ARRAY['wa', 'cms', 'admin', 'api', 'login', 'reader', 'share', 'brands-cms', 'tag', 'recipes', 'producers',
                                    'articles', 'fonts', 'house-ads', 'img', 'notes', 'gen'])
     OR EXISTS (SELECT 1 FROM public.cms_documents d WHERE d.brand = v_doc.brand AND d.id <> v_doc.id AND lower(d.slug) = lower(v_slug))
     OR EXISTS (SELECT 1 FROM public.cms_redirects r WHERE r.brand = v_doc.brand AND r.document_id IS DISTINCT FROM v_doc.id
                AND lower(rtrim(r.legacy_path, '/')) IN ('/' || lower(v_slug), '/' || v_doc.brand || '/' || lower(v_slug))
                AND NOT (r.document_id IS NULL AND r.target_path IS NOT NULL
                         AND lower(rtrim(r.target_path, '/')) IN ('/' || lower(v_slug), '/' || v_doc.brand || '/' || lower(v_slug)))) LOOP
    v_n := v_n + 1;
    v_slug := v_base || '-' || v_n;
  END LOOP;

  IF coalesce(v_doc.metadata #>> '{legacy_dates,published_date}', '') ~ '^\d{4}-\d{2}-\d{2}' THEN
    v_legacy := (left(v_doc.metadata #>> '{legacy_dates,published_date}', 10)::date + time '12:00') AT TIME ZONE 'America/New_York';
  END IF;
  v_when := coalesce(p_publish_at, v_doc.published_at, v_legacy, clock_timestamp());

  UPDATE public.cms_documents SET
    slug = v_slug,
    publication_state = 'published',
    published_at = v_when,
    metadata = (metadata - 'unpublished_at') || jsonb_build_object('published_by', p_actor),
    revision = revision + 1,
    updated_at = clock_timestamp()
  WHERE id = p_document_id RETURNING * INTO v_doc;
  INSERT INTO public.cms_document_revisions (document_id, revision, snapshot, actor, reason)
    VALUES (v_doc.id, v_doc.revision, to_jsonb(v_doc), p_actor, 'publish');
  RETURN to_jsonb(v_doc);
END;
$$;

CREATE OR REPLACE FUNCTION public.cms_publish_issue(p_issue_uuid uuid, p_publish_at timestamptz, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_issue public.issues%ROWTYPE;
  v_row public.cms_documents%ROWTYPE;
  v_published integer := 0;
  v_already integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
BEGIN
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An actor is required';
  END IF;
  SELECT * INTO v_issue FROM public.issues WHERE id = p_issue_uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Issue not found';
  END IF;
  IF v_issue.status IS DISTINCT FROM 'review' AND v_issue.status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'This issue is not ready to publish';
  END IF;
  SELECT count(*) INTO v_already FROM public.cms_documents WHERE issue_uuid = p_issue_uuid AND publication_state = 'published';
  FOR v_row IN
    SELECT * FROM public.cms_documents
    WHERE issue_uuid = p_issue_uuid AND publication_state <> 'published'
    ORDER BY title, id
  LOOP
    BEGIN
      PERFORM public.cms_publish_document(v_row.id, v_row.revision, p_publish_at, p_actor);
      v_published := v_published + 1;
      v_ids := v_ids || jsonb_build_array(v_row.id);
    EXCEPTION
      WHEN SQLSTATE '22023' OR SQLSTATE '40001' THEN
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object(
          'id', v_row.id, 'title', coalesce(v_row.title, ''), 'reason', SQLERRM));
    END;
  END LOOP;
  UPDATE public.issues SET stats = coalesce(stats, '{}'::jsonb) || jsonb_build_object(
    'website_published_at', to_jsonb(clock_timestamp()),
    'website_published_by', p_actor,
    'website_published_count', v_published,
    'website_skipped_count', jsonb_array_length(v_skipped)
  ) WHERE id = p_issue_uuid;
  RETURN jsonb_build_object(
    'issue_uuid', p_issue_uuid,
    'published', v_published,
    'already', v_already,
    'published_ids', v_ids,
    'skipped', v_skipped
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cms_publish_document(uuid, integer, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_publish_document(uuid, integer, timestamptz, text) TO service_role;
REVOKE ALL ON FUNCTION public.cms_publish_issue(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_publish_issue(uuid, timestamptz, text) TO service_role;
