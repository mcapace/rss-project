-- Publishing a whole issue puts out only its drafts and the items under review (2026-12-02). It used to take
-- everything in the issue that was not on the website, which brought back any story or review an editor had
-- deliberately unpublished. An unpublished item now stays down until an editor publishes it on its own.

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
    WHERE issue_uuid = p_issue_uuid AND publication_state IN ('draft', 'review')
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

REVOKE ALL ON FUNCTION public.cms_publish_issue(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_publish_issue(uuid, timestamptz, text) TO service_role;
