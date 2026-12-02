import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand } from "@/lib/cms/access";
import { cmsDb } from "@/lib/cms/db";
import { cmsFailure } from "@/lib/cms/http";
import { brandValue } from "@/lib/cms/validation";
import { csvEscape } from "@/lib/wa/punch";

export const runtime = "nodejs";

/** The ratings on screen, as a spreadsheet. Filters follow the library query. */
export async function GET(request: Request) {
  try {
    const user = await requireCmsUser();
    const url = new URL(request.url);
    const brand = brandValue(url.searchParams.get("brand"));
    assertBrand(user, brand);
    const issue = url.searchParams.get("issue") || "";
    const style = url.searchParams.get("style") || "";
    const { data, error } = await cmsDb().from("cms_documents").select("title,slug,public_url,published_at,metadata")
      .eq("brand", brand).in("kind", ["rating", "product_review"]).order("updated_at", { ascending: false }).limit(2000);
    if (error) throw new Error(error.message);
    const lines = ["title,producer,style,score,price,abv,issue,taster,publish date,url"];
    for (const row of data || []) {
      const rating = row.metadata && typeof row.metadata === "object" ? (row.metadata as { rating?: Record<string, unknown> }).rating || {} : {};
      const category = String(rating.category || "");
      const named = String(rating.issue || "");
      if (issue && named !== issue) continue;
      if (style && category !== style) continue;
      lines.push([row.title, rating.producer, category, rating.score, rating.price, rating.abv, named, rating.taster, String(row.published_at || "").slice(0, 10), row.public_url || row.slug].map(csvEscape).join(","));
    }
    return new Response(lines.join("\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=ratings.csv" } });
  } catch (error) { return cmsFailure(error); }
}
