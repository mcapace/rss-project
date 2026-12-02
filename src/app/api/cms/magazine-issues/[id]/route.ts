import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { magazineIssueFields } from "@/lib/cms/magazine";
import { saveMagazineIssue } from "@/lib/cms/magazine-server";
import type { CmsBrand } from "@/lib/cms/types";
import { isUuid } from "@/lib/cms/validation";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** Edit an issue. The body carries every field, as the edit form shows them; a rename follows onto its reviews. */
export async function PATCH(request: Request, context: Context) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const { id } = await context.params;
    if (!isUuid(id)) throw new CmsError(404, "Issue not found.", "not_found");
    const { data: issue, error } = await cmsDb().from("cms_magazine_issues").select("id,brand").eq("id", id).in("brand", user.brands).maybeSingle();
    if (error) databaseError(error);
    if (!issue) throw new CmsError(404, "Issue not found.", "not_found");
    const fields = magazineIssueFields(await readJson(request, 32_000));
    return cmsJson({ issue: await saveMagazineIssue(issue.brand as CmsBrand, id, fields, user.id) });
  } catch (error) { return cmsFailure(error); }
}
