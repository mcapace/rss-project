import { CmsError } from "./access";
import type { CmsBrand } from "./types";

/** A magazine issue as the CMS lists it (cms_magazine_issue_summaries), with its counts. */
export type MagazineIssue = {
  id: string;
  brand: CmsBrand;
  name: string;
  slug: string;
  season: MagazineSeason | null;
  year: number | null;
  sort_key: number;
  on_sale: string | null;
  cover_url: string;
  blurb: string;
  collage_url: string;
  digital_url: string;
  updated_at: string | null;
  updated_by: string | null;
  ratings: number;
  stories: number;
  live_ratings: number;
  live_stories: number;
  scheduled: number;
  /** Drafts and items under review that Publish issue would put live (a missing score or note still stops one). */
  ready: number;
  /** Drafts still flagged in the review queue; publishing the issue skips them until they are resolved. */
  held: number;
};

/** In publishing order: a Winter issue is the December issue of its year. */
export const MAGAZINE_SEASONS = ["Spring", "Summer", "Fall", "Winter"] as const;
export type MagazineSeason = typeof MAGAZINE_SEASONS[number];

export type MagazineIssueFields = {
  name: string;
  season: MagazineSeason | null;
  year: number | null;
  on_sale: string | null;
  cover_url: string;
  blurb: string;
  collage_url: string;
  digital_url: string;
};

const text = (value: unknown, label: string, max: number) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new CmsError(422, `${label} must be text.`, "validation_failed");
  const trimmed = value.trim();
  if (trimmed.length > max) throw new CmsError(422, `${label} is too long.`, "validation_failed");
  return trimmed;
};

/** The fields of an issue from a request body. The database checks the rest (links, duplicate names). */
export function magazineIssueFields(input: Record<string, unknown>): MagazineIssueFields {
  const seasonText = text(input.season, "Season", 20);
  const season = seasonText ? MAGAZINE_SEASONS.find(item => item.toLowerCase() === seasonText.toLowerCase()) : null;
  if (seasonText && !season) throw new CmsError(422, "Season must be Spring, Summer, Fall or Winter.", "validation_failed");
  const yearText = input.year === undefined || input.year === null ? "" : String(input.year).trim();
  if (yearText && !/^\d{4}$/.test(yearText)) throw new CmsError(422, "The year must be four digits.", "validation_failed");
  const onSale = text(input.on_sale, "On-sale date", 10);
  if (onSale && (!/^\d{4}-\d{2}-\d{2}$/.test(onSale) || Number.isNaN(Date.parse(`${onSale}T00:00:00Z`)))) throw new CmsError(422, "Use a date like 2027-03-17.", "validation_failed");
  return {
    name: text(input.name, "The name", 120),
    season: season ?? null,
    year: yearText ? Number(yearText) : null,
    on_sale: onSale || null,
    cover_url: text(input.cover_url, "The cover image", 2000),
    blurb: text(input.blurb, "The blurb", 4000),
    collage_url: text(input.collage_url, "The collage image", 2000),
    digital_url: text(input.digital_url, "The digital edition link", 2000),
  };
}

const count = (value: unknown) => Number(value ?? 0) || 0;
const str = (value: unknown) => (typeof value === "string" ? value : "");

export function normalizeMagazineIssue(row: Record<string, unknown>): MagazineIssue {
  return {
    id: String(row.id), brand: row.brand as CmsBrand, name: str(row.name), slug: str(row.slug),
    season: MAGAZINE_SEASONS.find(season => season === row.season) ?? null,
    year: typeof row.year === "number" ? row.year : row.year ? Number(row.year) : null,
    sort_key: count(row.sort_key), on_sale: typeof row.on_sale === "string" ? row.on_sale : null,
    cover_url: str(row.cover_url), blurb: str(row.blurb), collage_url: str(row.collage_url), digital_url: str(row.digital_url),
    updated_at: typeof row.updated_at === "string" ? row.updated_at : null, updated_by: typeof row.updated_by === "string" ? row.updated_by : null,
    ratings: count(row.ratings), stories: count(row.stories), live_ratings: count(row.live_ratings), live_stories: count(row.live_stories), scheduled: count(row.scheduled), ready: count(row.ready), held: count(row.held),
  };
}
