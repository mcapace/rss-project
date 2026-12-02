import { readFile } from "node:fs/promises";
import path from "node:path";
import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand } from "@/lib/cms/access";
import { cmsDb } from "@/lib/cms/db";
import { auditRatings, triageGroups } from "@/lib/cms/finish";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { brandValue } from "@/lib/cms/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = await requireCmsUser();
    const brand = brandValue(new URL(request.url).searchParams.get("brand"));
    assertBrand(user, brand);
    const report = new URL(request.url).searchParams.get("report");
    if (report === "audit") return cmsJson(await audit(brand));
    const rows: { kind: string; reason: string }[] = [];
    for (let from = 0; rows.length < 4000 && from < 8000; from += 1000) {
      const { data, error } = await cmsDb().from("cms_documents").select("kind,metadata").eq("brand", brand).or("publication_state.eq.review,metadata->review->>required.eq.true").order("id").range(from, from + 999);
      if (error) throw error;
      const page = data || [];
      for (const row of page) {
        const review = row.metadata && typeof row.metadata === "object" ? (row.metadata as { review?: { reasons?: unknown } }).review : null;
        const reasons = Array.isArray(review?.reasons) ? review.reasons.filter((item): item is string => typeof item === "string") : [];
        rows.push({ kind: String(row.kind), reason: reasons[0] || "" });
      }
      if (page.length < 1000) break;
    }
    return cmsJson({ total: rows.length, groups: triageGroups(rows) });
  } catch (error) { return cmsFailure(error); }
}

async function audit(brand: string) {
  const file = brand === "wa" ? await publicRatings() : [];
  const documents: { slug: string | null; title: string; state: string; producer: string }[] = [];
  for (let from = 0; from < 12000; from += 1000) {
    const { data, error } = await cmsDb().from("cms_documents").select("slug,title,publication_state,metadata").eq("brand", brand).in("kind", ["rating", "product_review"]).order("id").range(from, from + 999);
    if (error) throw error;
    const page = data || [];
    for (const row of page) {
      const rating = row.metadata && typeof row.metadata === "object" ? (row.metadata as { rating?: { producer?: unknown } }).rating : null;
      documents.push({ slug: row.slug, title: row.title || "Untitled", state: row.publication_state || "", producer: typeof rating?.producer === "string" ? rating.producer : "" });
    }
    if (page.length < 1000) break;
  }
  return auditRatings(file, documents);
}

async function publicRatings() {
  const text = await readFile(path.join(process.cwd(), "public/wa/ratings.json"), "utf8");
  const table = JSON.parse(text) as { cols: string[]; rows: unknown[][] };
  const at = (name: string) => table.cols.indexOf(name);
  return table.rows.map(row => ({ slug: String(row[at("slug")] || ""), title: String(row[at("n")] || ""), producer: String(row[at("pr")] || "") })).filter(row => row.slug);
}
