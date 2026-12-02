import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { isUuid } from "@/lib/cms/validation";
import { refreshEmbeddingsAfter } from "@/lib/editorial/server/refresh-published";

export const runtime = "nodejs";
export const maxDuration = 60;

type PublishRow = {
  issue_id: string;
  name: string;
  published: number;
  already: number;
  unpublished: number;
  published_ids: string[];
  skipped: { id: string; title: string; reason: string }[];
};

type Context = { params: Promise<{ id: string }> };

/**
 * Publish or schedule a whole magazine issue: every story and review in it that is a draft or under review.
 * Body: { publish_at? } — a future time schedules them; omitted means now. Items an editor unpublished stay down
 * (counted in `unpublished`), and items that cannot publish yet come back in `skipped` with the reason.
 */
export async function POST(request: Request, context: Context) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const { id } = await context.params;
    if (!isUuid(id)) throw new CmsError(404, "Issue not found.", "not_found");
    const db = cmsDb();
    const { data: issue, error: issueError } = await db.from("cms_magazine_issues").select("id,brand").eq("id", id).in("brand", user.brands).maybeSingle();
    if (issueError) databaseError(issueError);
    if (!issue) throw new CmsError(404, "Issue not found.", "not_found");
    const body = await readJson(request);
    let publishAt: string | null = null;
    if (body.publish_at !== undefined && body.publish_at !== null) {
      const when = new Date(String(body.publish_at));
      if (Number.isNaN(when.getTime())) throw new CmsError(422, "The publish time is not a valid date.", "validation_failed");
      if (when.getTime() > Date.now() + 366 * 864e5) throw new CmsError(422, "An issue can be scheduled at most a year ahead.", "validation_failed");
      publishAt = when.toISOString();
    }
    const { data, error } = await db.rpc("cms_publish_magazine_issue", { p_issue_id: id, p_publish_at: publishAt, p_actor: user.id });
    if (error) {
      if (error.code === "P0002") throw new CmsError(404, "Issue not found.", "not_found");
      databaseError(error);
    }
    const result = data as PublishRow;
    refreshEmbeddingsAfter(result.published_ids);
    return cmsJson({ issue_id: result.issue_id, name: result.name, published: result.published, already: result.already, unpublished: result.unpublished ?? 0, skipped: result.skipped ?? [] });
  } catch (error) { return cmsFailure(error); }
}
