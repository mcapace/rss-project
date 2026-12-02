import "server-only";
import { CmsError } from "./access";
import { cmsDb, databaseError } from "./db";
import { normalizeMagazineIssue, type MagazineIssue, type MagazineIssueFields } from "./magazine";
import type { CmsBrand } from "./types";

/** The public shape: issues with a live review or story, newest first. */
export type PublicMagazineIssue = {
  id: string; name: string; slug: string; season: string | null; year: number | null; on_sale: string | null;
  cover_url: string; blurb: string; collage_url: string; digital_url: string; ratings: number; stories: number;
};

/** Database refusals an editor can act on keep their message; the rest map as usual. */
export function magazineError(error: { code?: string; message?: string }): never {
  if (error.code === "P0002") throw new CmsError(404, "Issue not found.", "not_found");
  if (error.code === "22023" && error.message) throw new CmsError(422, error.message.replace(/\.?$/, "."), "validation_failed");
  databaseError(error);
}

export async function listMagazineIssues(brands: CmsBrand[]): Promise<MagazineIssue[]> {
  const { data, error } = await cmsDb().rpc("cms_magazine_issue_summaries", { p_brands: brands });
  if (error) magazineError(error);
  return ((data || []) as Record<string, unknown>[]).map(normalizeMagazineIssue);
}

export async function saveMagazineIssue(brand: CmsBrand, id: string | null, fields: MagazineIssueFields, actor: string): Promise<MagazineIssue> {
  const db = cmsDb();
  const { data, error } = await db.rpc("cms_save_magazine_issue", {
    p_brand: brand, p_id: id, p_name: fields.name, p_season: fields.season ?? "", p_year: fields.year, p_on_sale: fields.on_sale,
    p_cover: fields.cover_url, p_blurb: fields.blurb, p_collage: fields.collage_url, p_digital: fields.digital_url, p_actor: actor,
  });
  if (error) magazineError(error);
  const savedId = String((data as { id: string }).id);
  const saved = (await listMagazineIssues([brand])).find(issue => issue.id === savedId);
  if (!saved) throw new CmsError(500, "The issue was saved but could not be read back.");
  return saved;
}

export async function publicMagazineIssues(brand: CmsBrand): Promise<PublicMagazineIssue[]> {
  const { data, error } = await cmsDb().rpc("cms_public_magazine_issues", { p_brand: brand });
  if (error) throw error;
  return ((data || []) as Record<string, unknown>[]).map(row => ({
    id: String(row.id), name: String(row.name || ""), slug: String(row.slug || ""),
    season: typeof row.season === "string" ? row.season : null, year: typeof row.year === "number" ? row.year : null,
    on_sale: typeof row.on_sale === "string" ? row.on_sale : null,
    cover_url: String(row.cover_url || ""), blurb: String(row.blurb || ""), collage_url: String(row.collage_url || ""), digital_url: String(row.digital_url || ""),
    ratings: Number(row.ratings || 0), stories: Number(row.stories || 0),
  }));
}
