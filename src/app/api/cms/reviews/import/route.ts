import { createHash, randomUUID } from "node:crypto";
import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { brandValue } from "@/lib/cms/validation";
import { parseReviewCsv } from "@/lib/wa/punch";

export const runtime = "nodejs";

/** Preview a Buying Guide spreadsheet, then create the rows as rating drafts held for review. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const body = await readJson(request, 2_000_000);
    const brand = brandValue(body.brand);
    assertBrand(user, brand);
    const parsed = parseReviewCsv(typeof body.csv === "string" ? body.csv : "");
    if (!body.confirm) return cmsJson({ rows: parsed.rows, errors: parsed.errors });
    if (!parsed.rows.length) throw new CmsError(422, parsed.errors[0] || "There are no reviews to import.");
    const issue = typeof body.issue_uuid === "string" ? body.issue_uuid : null;
    const created = [];
    const failures = [];
    for (const row of parsed.rows) {
      const document = {
        brand, kind: "rating", source_system: "print", source_key: `review-csv:${issue || "none"}:${randomUUID()}`,
        title: row.title, byline: row.taster, body_html: row.note ? `<p>${row.note.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[char] || char))}</p>` : "<p></p>", excerpt: "",
        issue_uuid: issue, publication_state: "review",
        metadata: { rating: { score: row.score, price: row.price, abv: row.abv, category: row.style, producer: row.producer, taster: row.taster }, review: { required: true, reasons: ["extracted from print"] } },
        source_payload: { line: row.line },
      };
      const sourceHash = createHash("sha256").update(JSON.stringify(document)).digest("hex");
      const { data, error } = await cmsDb().rpc("cms_ingest_document", { p_document: { ...document, source_hash: sourceHash }, p_actor: user.id });
      if (error) failures.push({ line: row.line, title: row.title, reason: error.message });
      else created.push(data);
    }
    if (failures.length && !created.length) throw new CmsError(422, failures[0].reason);
    return cmsJson({ created: created.length, failures });
  } catch (error) { return cmsFailure(error); }
}
