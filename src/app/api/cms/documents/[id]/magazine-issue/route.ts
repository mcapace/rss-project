import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb } from "@/lib/cms/db";
import { getCmsDocument } from "@/lib/cms/documents-server";
import { sanitizeCmsHtml } from "@/lib/cms/html";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { magazineError } from "@/lib/cms/magazine-server";
import type { CmsDocument } from "@/lib/cms/types";
import { isUuid } from "@/lib/cms/validation";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/**
 * Put a story or review in a magazine issue, or take it out (issue_id: null). The change is its own revision, and a
 * review's issue name follows. Body: { expected_revision, issue_id }.
 */
export async function PUT(request: Request, context: Context) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const { id } = await context.params;
    await getCmsDocument(id, user);
    const body = await readJson(request);
    if (!Number.isInteger(body.expected_revision) || Number(body.expected_revision) < 1) throw new CmsError(422, "Changing the issue requires the version you opened.", "validation_failed");
    const issue = body.issue_id ?? null;
    if (issue !== null && (typeof issue !== "string" || !isUuid(issue))) throw new CmsError(422, "Choose an issue.", "validation_failed");
    const { data, error } = await cmsDb().rpc("cms_set_document_magazine_issue", { p_document_id: id, p_expected_revision: body.expected_revision, p_issue_id: issue, p_actor: user.id });
    if (error) {
      if (error.code === "40001" || error.message?.includes("revision_conflict")) throw new CmsError(409, "Another editor saved a newer version. Reload before changing the issue.", "revision_conflict");
      magazineError(error);
    }
    const saved = data as CmsDocument;
    return cmsJson({ document: saved, preview_html: sanitizeCmsHtml(saved.body_html || "") });
  } catch (error) { return cmsFailure(error); }
}
