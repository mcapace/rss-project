-- Publish a whole magazine issue from the Issues page (2026-12-02), as Print intake already does for a PDF issue.
-- Every story and review in the issue that is a draft or under review publishes now or at a scheduled time. Items an
-- editor took down stay down, and items that cannot publish yet (no score, no note) are listed with the reason.
-- The CMS list gains two counts: ready (would publish now) and held (still flagged in the review queue, which
-- publishing skips), so the page offers the button only when something is ready and says what stays back.

CREATE OR REPLACE FUNCTION public.cms_publish_magazine_issue(p_issue_id uuid, p_publish_at timestamptz, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_issue public.cms_magazine_issues%ROWTYPE;
  v_row public.cms_documents%ROWTYPE;
  v_published integer := 0;
  v_already integer := 0;
  v_unpublished integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
BEGIN
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An actor is required';
  END IF;
  SELECT * INTO v_issue FROM public.cms_magazine_issues WHERE id = p_issue_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Issue not found';
  END IF;
  SELECT count(*) FILTER (WHERE publication_state = 'published'), count(*) FILTER (WHERE publication_state = 'unpublished')
    INTO v_already, v_unpublished
    FROM public.cms_documents WHERE magazine_issue_id = p_issue_id;
  FOR v_row IN
    SELECT * FROM public.cms_documents
    WHERE magazine_issue_id = p_issue_id AND publication_state IN ('draft', 'review')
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
  UPDATE public.cms_magazine_issues SET updated_at = clock_timestamp(), updated_by = p_actor WHERE id = p_issue_id AND v_published > 0;
  RETURN jsonb_build_object(
    'issue_id', p_issue_id,
    'name', v_issue.name,
    'published', v_published,
    'already', v_already,
    'unpublished', v_unpublished,
    'published_ids', v_ids,
    'skipped', v_skipped
  );
END;
$$;

-- The CMS list, as before, plus what Publish issue would put live and what the review queue still holds.
DROP FUNCTION IF EXISTS public.cms_magazine_issue_summaries(text[]);
CREATE FUNCTION public.cms_magazine_issue_summaries(p_brands text[])
RETURNS TABLE (id uuid, brand text, name text, slug text, season text, year integer, sort_key integer, on_sale date,
  cover_url text, blurb text, collage_url text, digital_url text, updated_at timestamptz, updated_by text,
  ratings bigint, stories bigint, live_ratings bigint, live_stories bigint, scheduled bigint, ready bigint, held bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.id, i.brand, i.name, i.slug, i.season, i.year, i.sort_key, i.on_sale, i.cover_url, i.blurb, i.collage_url, i.digital_url,
    i.updated_at, i.updated_by,
    count(d.id) FILTER (WHERE d.kind IN ('rating', 'product_review')),
    count(d.id) FILTER (WHERE d.kind IN ('article', 'legacy_record')),
    count(d.id) FILTER (WHERE d.kind IN ('rating', 'product_review') AND d.publication_state = 'published' AND (d.published_at IS NULL OR d.published_at <= now())),
    count(d.id) FILTER (WHERE d.kind IN ('article', 'legacy_record') AND d.publication_state = 'published' AND (d.published_at IS NULL OR d.published_at <= now())),
    count(d.id) FILTER (WHERE d.publication_state = 'published' AND d.published_at > now()),
    count(d.id) FILTER (WHERE d.publication_state IN ('draft', 'review') AND NOT coalesce(d.metadata #> '{review,required}' = 'true'::jsonb, false)),
    count(d.id) FILTER (WHERE d.publication_state IN ('draft', 'review') AND coalesce(d.metadata #> '{review,required}' = 'true'::jsonb, false))
  FROM public.cms_magazine_issues i
  LEFT JOIN public.cms_documents d ON d.magazine_issue_id = i.id
  WHERE i.brand = ANY (p_brands)
  GROUP BY i.id
  ORDER BY i.sort_key DESC, i.on_sale DESC NULLS LAST, i.name DESC
$$;

REVOKE ALL ON FUNCTION public.cms_publish_magazine_issue(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_magazine_issue_summaries(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_publish_magazine_issue(uuid, timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_magazine_issue_summaries(text[]) TO service_role;
