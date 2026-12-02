-- Editorial issues and the style pick list.
-- The issues table is print intake (an uploaded PDF). Magazine issues are the
-- public Issue filter and the magazine page, which editors manage themselves.
-- A document points at one with magazine_issue_id. An issue is public only
-- once a rating linked to it is published and due.

CREATE TABLE IF NOT EXISTS public.cms_magazine_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand text NOT NULL CHECK (brand IN ('wa', 'ws', 'ca', 'mw')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  slug text NOT NULL,
  season text,
  year integer CHECK (year IS NULL OR year BETWEEN 1900 AND 2100),
  sort_key integer NOT NULL DEFAULT 0,
  on_sale date,
  cover_url text NOT NULL DEFAULT '',
  blurb text NOT NULL DEFAULT '',
  collage_url text NOT NULL DEFAULT '',
  digital_url text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand, slug)
);

ALTER TABLE public.cms_documents
  ADD COLUMN IF NOT EXISTS magazine_issue_id uuid REFERENCES public.cms_magazine_issues(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS cms_documents_magazine_issue_idx ON public.cms_documents (magazine_issue_id);

CREATE TABLE IF NOT EXISTS public.cms_styles (
  brand text NOT NULL CHECK (brand IN ('wa', 'ws', 'ca', 'mw')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  family text NOT NULL DEFAULT 'whisky' CHECK (family IN ('whisky', 'agave')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand, name)
);

ALTER TABLE public.cms_magazine_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cms_styles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_magazine_issues FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.cms_styles FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cms_magazine_issues TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cms_styles TO service_role;

INSERT INTO public.cms_styles (brand, name, family) VALUES
  ('wa', 'Single Malt Scotch', 'whisky'),
  ('wa', 'Blended Scotch Whisky', 'whisky'),
  ('wa', 'Bourbon/Tennessee Whiskey', 'whisky'),
  ('wa', 'Rye Whiskey', 'whisky'),
  ('wa', 'Single Malt American Whiskey', 'whisky'),
  ('wa', 'American Malt Whiskey', 'whisky'),
  ('wa', 'Irish', 'whisky'),
  ('wa', 'Japanese Whisky', 'whisky'),
  ('wa', 'Canadian', 'whisky'),
  ('wa', 'Tequila Blanco', 'agave'),
  ('wa', 'Tequila Reposado', 'agave'),
  ('wa', 'Tequila Añejo', 'agave'),
  ('wa', 'Tequila Extra Añejo', 'agave'),
  ('wa', 'Mezcal', 'agave')
ON CONFLICT DO NOTHING;

-- Issues named on migrated ratings, so the finder has somewhere to point.
INSERT INTO public.cms_magazine_issues (brand, name, slug, season, year, sort_key)
SELECT DISTINCT d.brand,
  btrim(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue')),
  public.cms_slugify(btrim(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue'))),
  (regexp_match(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue'), '(Winter|Spring|Summer|Fall)', 'i'))[1],
  nullif((regexp_match(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue'), '(\d{4})'))[1], '')::integer,
  coalesce(nullif((regexp_match(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue'), '(\d{4})'))[1], '')::integer, 0) * 10
FROM public.cms_documents d
WHERE d.kind IN ('rating', 'product_review', 'article', 'legacy_record')
  AND length(btrim(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue', ''))) BETWEEN 1 AND 120
ON CONFLICT (brand, slug) DO NOTHING;

UPDATE public.cms_documents d
SET magazine_issue_id = i.id
FROM public.cms_magazine_issues i
WHERE d.magazine_issue_id IS NULL
  AND i.brand = d.brand
  AND i.name = btrim(coalesce(d.metadata #>> '{rating,issue}', d.metadata ->> 'issue', ''));

CREATE OR REPLACE FUNCTION public.cms_save_magazine_issue(
  p_brand text, p_id uuid, p_name text, p_season text, p_year integer, p_on_sale date,
  p_cover text, p_blurb text, p_collage text, p_digital text, p_actor text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_slug text;
  v_sort integer;
BEGIN
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An actor is required';
  END IF;
  IF p_brand NOT IN ('wa', 'ws', 'ca', 'mw') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Choose a supported publication';
  END IF;
  IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'An issue needs a name';
  END IF;
  v_slug := public.cms_slugify(btrim(p_name));
  v_sort := coalesce(p_year, 0) * 10 + CASE lower(coalesce(p_season, ''))
    WHEN 'winter' THEN 0 WHEN 'spring' THEN 1 WHEN 'summer' THEN 2 WHEN 'fall' THEN 3 ELSE 0 END;
  IF p_id IS NULL THEN
    INSERT INTO public.cms_magazine_issues (brand, name, slug, season, year, sort_key, on_sale, cover_url, blurb, collage_url, digital_url)
    VALUES (p_brand, btrim(p_name), v_slug, nullif(btrim(coalesce(p_season, '')), ''), p_year, v_sort, p_on_sale,
      coalesce(p_cover, ''), coalesce(p_blurb, ''), coalesce(p_collage, ''), coalesce(p_digital, ''))
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cms_magazine_issues SET
      name = btrim(p_name), slug = v_slug, season = nullif(btrim(coalesce(p_season, '')), ''), year = p_year, sort_key = v_sort,
      on_sale = p_on_sale, cover_url = coalesce(p_cover, ''), blurb = coalesce(p_blurb, ''), collage_url = coalesce(p_collage, ''), digital_url = coalesce(p_digital, '')
    WHERE id = p_id AND brand = p_brand
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Issue not found';
    END IF;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'name', btrim(p_name), 'slug', v_slug);
END $$;

CREATE OR REPLACE FUNCTION public.cms_public_magazine_issues(p_brand text)
RETURNS TABLE (id uuid, name text, slug text, season text, year integer, on_sale date, cover_url text, blurb text, collage_url text, digital_url text, ratings bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.id, i.name, i.slug, i.season, i.year, i.on_sale, i.cover_url, i.blurb, i.collage_url, i.digital_url, count(d.id)
  FROM public.cms_magazine_issues i
  JOIN public.cms_documents d ON d.magazine_issue_id = i.id
  WHERE i.brand = p_brand
    AND d.kind IN ('rating', 'product_review')
    AND d.publication_state = 'published'
    AND (d.published_at IS NULL OR d.published_at <= now())
  GROUP BY i.id
  HAVING count(d.id) > 0
  ORDER BY i.sort_key DESC, i.name DESC
$$;

REVOKE ALL ON FUNCTION public.cms_save_magazine_issue(text, uuid, text, text, integer, date, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_public_magazine_issues(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_save_magazine_issue(text, uuid, text, text, integer, date, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_public_magazine_issues(text) TO service_role;
