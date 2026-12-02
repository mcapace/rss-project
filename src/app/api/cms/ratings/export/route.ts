import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, CmsError } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure } from "@/lib/cms/http";
import { brandValue, isUuid } from "@/lib/cms/validation";
import { csvEscape } from "@/lib/wa/punch";

export const runtime = "nodejs";
export const maxDuration = 60;

const PAGE = 1000;
const MAX_ROWS = 50_000;

/**
 * Ratings as a spreadsheet, every row rather than the first page. Filters: magazine_issue (an issue id), issue (an
 * issue name, for older links) and style. Text that a spreadsheet would run as a formula is quoted by csvEscape.
 */
export async function GET(request: Request) {
  try {
    const user = await requireCmsUser();
    const url = new URL(request.url);
    const brand = brandValue(url.searchParams.get("brand"));
    assertBrand(user, brand);
    const magazineIssue = url.searchParams.get("magazine_issue") || "";
    if (magazineIssue && !isUuid(magazineIssue)) throw new CmsError(422, "Choose an issue.", "validation_failed");
    const issue = (url.searchParams.get("issue") || "").trim();
    const style = (url.searchParams.get("style") || "").trim();

    let issueName = issue;
    if (magazineIssue) {
      const { data, error } = await cmsDb().from("cms_magazine_issues").select("name").eq("id", magazineIssue).eq("brand", brand).maybeSingle();
      if (error) databaseError(error);
      if (!data) throw new CmsError(404, "That issue was not found.", "not_found");
      issueName = (data as { name: string }).name;
    }

    const lines = ["title,producer,style,score,price,abv,issue,taster,state,publish date,url"];
    for (let from = 0; from < MAX_ROWS; from += PAGE) {
      let query = cmsDb().from("cms_documents").select("id,title,slug,public_url,published_at,publication_state,metadata")
        .eq("brand", brand).in("kind", ["rating", "product_review"]);
      if (magazineIssue) query = query.eq("magazine_issue_id", magazineIssue);
      else if (issue) query = query.eq("metadata->rating->>issue", issue);
      if (style) query = query.eq("metadata->rating->>category", style);
      const { data, error } = await query.order("updated_at", { ascending: false }).order("id").range(from, from + PAGE - 1);
      if (error) databaseError(error);
      const rows = data || [];
      for (const row of rows) {
        const rating = row.metadata && typeof row.metadata === "object" ? (row.metadata as { rating?: Record<string, unknown> }).rating || {} : {};
        lines.push([row.title, rating.producer, rating.category, rating.score, rating.price, rating.abv, rating.issue, rating.taster, row.publication_state,
          String(row.published_at || "").slice(0, 10), row.public_url || row.slug].map(csvEscape).join(","));
      }
      if (rows.length < PAGE) break;
    }
    const name = `ratings${issueName ? `-${issueName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : ""}.csv`;
    return new Response(`${lines.join("\r\n")}\r\n`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (error) { return cmsFailure(error); }
}
