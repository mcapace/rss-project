import { after } from "next/server";
import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { isUuid } from "@/lib/cms/validation";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import type { CmsDocument } from "@/lib/cms/types";
import { embeddingsConfigured, refreshDocumentEmbeddings } from "@/lib/editorial/server/embeddings";

export const runtime = "nodejs";

type PublishRow = {
  issue_uuid: string;
  published: number;
  already: number;
  unpublished?: number;
  published_ids: string[];
  skipped: { id: string; title: string; reason: string }[];
};

/** The database's own messages ("This issue is not ready to publish") are written for editors. */
function publishError(error: { code?: string; message?: string }): never {
  if (error.code === "P0002") throw new CmsError(404, "Issue not found.", "not_found");
  if (error.code === "22023" && error.message && error.message.length < 300) throw new CmsError(422, error.message, "validation_failed");
  databaseError(error);
}

/**
 * Publish or schedule every document in one issue that is ready for the website.
 * Body: { publish_at? } — a future time schedules the issue; omitted means now.
 * Items that still need review, or that are missing text or a score, stay as they are, and so do items an editor
 * unpublished (counted in `unpublished`).
 */
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const { id } = await context.params;
    if (!isUuid(id)) throw new CmsError(404, "Issue not found.", "not_found");
    const db = cmsDb();
    const { data: issue, error: issueError } = await db.from("issues").select("id,brand").eq("id", id).in("brand", user.brands).maybeSingle();
    if (issueError) databaseError(issueError);
    if (!issue) throw new CmsError(404, "Issue not found.", "not_found");
    const body = await readJson(request);
    let publishAt: string | null = null;
    if (body.publish_at !== undefined && body.publish_at !== null) {
      const when = new Date(String(body.publish_at));
      if (Number.isNaN(when.getTime())) throw new CmsError(422, "The publish time is not a valid date.");
      if (when.getTime() > Date.now() + 366 * 864e5) throw new CmsError(422, "An issue can be scheduled at most a year ahead.");
      publishAt = when.toISOString();
    }
    const { data, error } = await db.rpc("cms_publish_issue", { p_issue_uuid: id, p_publish_at: publishAt, p_actor: user.id });
    if (error) publishError(error);
    const result = data as PublishRow;
    const ids = Array.isArray(result.published_ids) ? result.published_ids : [];
    if (embeddingsConfigured() && ids.length) {
      after(async () => {
        for (const documentId of ids) {
          const { data: saved } = await cmsDb().from("cms_documents").select("*").eq("id", documentId).maybeSingle();
          if (!saved) continue;
          await refreshDocumentEmbeddings(cmsDb(), saved as CmsDocument).catch(failure => console.error(`Embedding refresh failed for ${documentId}:`, failure instanceof Error ? failure.message : failure));
        }
      });
    }
    return cmsJson({ issue_uuid: result.issue_uuid, published: result.published, already: result.already, unpublished: result.unpublished ?? 0, skipped: result.skipped ?? [] });
  } catch (error) { return cmsFailure(error); }
}
