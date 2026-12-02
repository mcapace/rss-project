import { createHash } from "node:crypto";
import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import type { CmsJsonObject } from "@/lib/cms/types";
import { brandValue, isUuid } from "@/lib/cms/validation";
import { parseReviewCsv } from "@/lib/wa/punch";

export const runtime = "nodejs";
export const maxDuration = 60;

const escapeHtml = (text: string) => text.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[char] || char));

/**
 * A Buying Guide spreadsheet. Without confirm it only reads the file and answers with the rows and the rows to fix.
 * With confirm it creates the rows as rating drafts held for review, in the chosen issue. Each row's key is its
 * publication, issue and title, so importing the same sheet again updates those drafts instead of adding copies.
 * Body: { brand, csv, magazine_issue_id?, confirm? }.
 */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const body = await readJson(request, 2_000_000);
    const brand = brandValue(body.brand);
    assertBrand(user, brand);
    const parsed = parseReviewCsv(typeof body.csv === "string" ? body.csv : "");
    const issueId = body.magazine_issue_id ?? null;
    if (issueId !== null && (typeof issueId !== "string" || !isUuid(issueId))) throw new CmsError(422, "Choose an issue.", "validation_failed");
    let issue: { id: string; name: string } | null = null;
    if (issueId) {
      const { data, error } = await cmsDb().from("cms_magazine_issues").select("id,name").eq("id", issueId).eq("brand", brand).maybeSingle();
      if (error) databaseError(error);
      if (!data) throw new CmsError(422, "Choose an issue of this publication.", "validation_failed");
      issue = data as { id: string; name: string };
    }
    if (body.confirm !== true) return cmsJson({ rows: parsed.rows, errors: parsed.errors, issue });
    if (!parsed.rows.length) throw new CmsError(422, parsed.errors[0] || "There are no reviews to import.", "validation_failed");

    let created = 0, updated = 0, unchanged = 0;
    const failures: { line: number; title: string; reason: string }[] = [];
    for (const row of parsed.rows) {
      const key = createHash("sha256").update(`${brand}\n${issue?.id ?? ""}\n${row.title.toLowerCase()}`).digest("hex").slice(0, 32);
      const rating: CmsJsonObject = { score: row.score, price: row.price, abv: row.abv, category: row.style, producer: row.producer, taster: row.taster };
      if (issue) rating.issue = issue.name;
      const document = {
        brand, kind: "rating", source_system: "manual", source_key: `review-csv:${key}`,
        title: row.title, byline: row.taster, excerpt: "",
        body_html: row.note ? row.note.split(/\n{2,}/).map(part => `<p>${escapeHtml(part).replace(/\n/g, "<br>")}</p>`).join("") : "<p></p>",
        publication_state: "review",
        metadata: { rating, review: { required: true, reasons: ["review_spreadsheet_import"] } },
        source_payload: { line: row.line, row },
      };
      const sourceHash = createHash("sha256").update(JSON.stringify(document)).digest("hex");
      const { data, error } = await cmsDb().rpc("cms_ingest_document", { p_document: { ...document, source_hash: sourceHash }, p_actor: user.id });
      if (error) { failures.push({ line: row.line, title: row.title, reason: error.message }); continue; }
      const action = (data as { action?: string } | null)?.action;
      if (action === "created") created++; else if (action === "unchanged") unchanged++; else updated++;
    }
    if (failures.length && !created && !updated && !unchanged) throw new CmsError(422, `Row ${failures[0].line}: ${failures[0].reason}`, "validation_failed");
    return cmsJson({ created, updated, unchanged, failures, errors: parsed.errors, issue });
  } catch (error) { return cmsFailure(error); }
}
