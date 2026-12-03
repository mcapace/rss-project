import "server-only";
import { cmsDb } from "./db";
import { replaceStyle, replaceTag, tallyVocabulary } from "./finish";
import type { CmsBrand } from "./types";

type Row = { id: string; title: string; revision: number; metadata: Record<string, unknown> };

async function save(row: Row, metadata: Record<string, unknown>, actor: string) {
  const { error } = await cmsDb().rpc("cms_save_document", {
    p_document_id: row.id, p_expected_revision: row.revision, p_patch: { metadata }, p_actor: actor,
  });
  return error?.message ?? null;
}

/** Preview or apply a tag rename. Each apply is a normal saved revision. One call rewrites up to 80 documents. */
export async function renameTagAcross(brand: CmsBrand, from: string, to: string, actor: string, confirm: boolean) {
  const matched: Row[] = [];
  for (let fromRow = 0; matched.length < 400 && fromRow < 5000; fromRow += 500) {
    const { data, error } = await cmsDb().from("cms_documents").select("id,title,revision,metadata").eq("brand", brand).contains("metadata", { tags: [from] }).order("id").range(fromRow, fromRow + 499);
    if (error) throw error;
    const page = (data || []) as Row[];
    matched.push(...page.filter(row => replaceTag(row.metadata.tags, from, to)));
    if (page.length < 500) break;
  }
  if (!confirm) return { matched: matched.length, saved: 0, remaining: matched.length, sample: matched.slice(0, 12).map(row => row.title) };
  let saved = 0;
  const failures: { title: string; reason: string }[] = [];
  for (const row of matched.slice(0, 80)) {
    const tags = replaceTag(row.metadata.tags, from, to);
    if (!tags) continue;
    const reason = await save(row, { ...row.metadata, tags }, actor);
    if (reason) failures.push({ title: row.title, reason }); else saved += 1;
  }
  return { matched: matched.length, saved, remaining: Math.max(0, matched.length - saved), failures, sample: [] as string[] };
}

/** The tags and sections in use across a publication's stories, for the tag list and the editor's suggestions. */
export async function listVocabulary(brand: CmsBrand) {
  const rows: { tags?: unknown; section?: unknown; categories?: unknown }[] = [];
  for (let fromRow = 0; fromRow < 40000; fromRow += 1000) {
    const { data, error } = await cmsDb().from("cms_documents").select("tags:metadata->tags,section:metadata->>section,categories:metadata->categories")
      .eq("brand", brand).in("kind", ["article", "legacy_record"]).order("id").range(fromRow, fromRow + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if ((data || []).length < 1000) break;
  }
  return tallyVocabulary(rows);
}

/** Preview or apply a style merge onto ratings. */
export async function mergeStyleAcross(brand: CmsBrand, from: string, to: string, actor: string, confirm: boolean) {
  const matched: Row[] = [];
  for (let fromRow = 0; matched.length < 400 && fromRow < 8000; fromRow += 500) {
    const { data, error } = await cmsDb().from("cms_documents").select("id,title,revision,metadata").eq("brand", brand).in("kind", ["rating", "product_review"]).filter("metadata->rating->>category", "eq", from).order("id").range(fromRow, fromRow + 499);
    if (error) throw error;
    const page = (data || []) as Row[];
    matched.push(...page);
    if (page.length < 500) break;
  }
  if (!confirm) return { matched: matched.length, saved: 0, remaining: matched.length, sample: matched.slice(0, 12).map(row => row.title) };
  let saved = 0;
  const failures: { title: string; reason: string }[] = [];
  for (const row of matched.slice(0, 80)) {
    const rating = row.metadata.rating && typeof row.metadata.rating === "object" ? { ...(row.metadata.rating as Record<string, unknown>) } : {};
    const category = replaceStyle(rating.category, from, to);
    if (!category) continue;
    const reason = await save(row, { ...row.metadata, rating: { ...rating, category } }, actor);
    if (reason) failures.push({ title: row.title, reason }); else saved += 1;
  }
  if (saved) await cmsDb().from("cms_styles").upsert({ brand, name: to, family: /tequila|mezcal/i.test(to) ? "agave" : "whisky" }, { onConflict: "brand,name" });
  return { matched: matched.length, saved, remaining: Math.max(0, matched.length - saved), failures, sample: [] as string[] };
}
