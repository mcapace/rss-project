import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { getCmsDocument } from "@/lib/cms/documents-server";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

/** Clears a review gate through cms_resolve_review. The note is required and kept. */
export async function POST(request: Request, context: Context) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const { id } = await context.params;
    const current = await getCmsDocument(id, user);
    const body = await readJson(request);
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length < 1 || note.length > 2000) throw new CmsError(422, "A note of what you checked is required.");
    if (body.expected_revision !== current.revision) throw new CmsError(409, "This document changed. Reload it and try again.");
    const { data, error } = await cmsDb().rpc("cms_resolve_review", {
      p_document_id: id, p_expected_revision: current.revision, p_patch: {}, p_actor: user.id, p_note: note,
    });
    if (error) databaseError(error);
    return cmsJson({ document: data });
  } catch (error) { return cmsFailure(error); }
}
