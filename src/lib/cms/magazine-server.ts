import "server-only";
import { cmsDb } from "./db";
import type { CmsBrand, CmsDocument } from "./types";

export type MagazineIssue = {
  id: string; name: string; slug: string; season: string | null; year: number | null; on_sale: string | null;
  cover_url: string; blurb: string; collage_url: string; digital_url: string; ratings?: number;
};

function row(value: Record<string, unknown>): MagazineIssue {
  return {
    id: String(value.id), name: String(value.name), slug: String(value.slug || ""),
    season: typeof value.season === "string" ? value.season : null,
    year: typeof value.year === "number" ? value.year : null,
    on_sale: typeof value.on_sale === "string" ? value.on_sale : null,
    cover_url: String(value.cover_url || ""), blurb: String(value.blurb || ""),
    collage_url: String(value.collage_url || ""), digital_url: String(value.digital_url || ""),
    ratings: typeof value.ratings === "number" ? value.ratings : undefined,
  };
}

export async function listMagazineIssues(brand: CmsBrand): Promise<MagazineIssue[]> {
  const { data, error } = await cmsDb().from("cms_magazine_issues").select("id,name,slug,season,year,on_sale,cover_url,blurb,collage_url,digital_url").eq("brand", brand).order("sort_key", { ascending: false });
  if (error) throw error;
  return ((data || []) as Record<string, unknown>[]).map(row);
}

export async function publicMagazineIssues(brand: CmsBrand): Promise<MagazineIssue[]> {
  const { data, error } = await cmsDb().rpc("cms_public_magazine_issues", { p_brand: brand });
  if (error) throw error;
  return ((data || []) as Record<string, unknown>[]).map(row);
}

/** Points a saved rating or story at the magazine issue named on it. Missing table or name leaves the document as it is. */
export async function linkMagazineIssue(document: CmsDocument): Promise<void> {
  const rating = document.metadata.rating;
  const named = rating && typeof rating === "object" && !Array.isArray(rating) && typeof (rating as { issue?: unknown }).issue === "string"
    ? (rating as { issue: string }).issue.trim()
    : typeof document.metadata.issue === "string" ? document.metadata.issue.trim() : "";
  if (!named) return;
  const { data, error } = await cmsDb().from("cms_magazine_issues").select("id").eq("brand", document.brand).eq("name", named).limit(1);
  if (error || !data?.length) return;
  await cmsDb().from("cms_documents").update({ magazine_issue_id: data[0].id }).eq("id", document.id);
}
