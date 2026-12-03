import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { listVocabulary, mergeStyleAcross, renameTagAcross } from "@/lib/cms/finish-server";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { brandValue } from "@/lib/cms/validation";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Every tag and section in use on the publication's stories, with counts. */
export async function GET(request: Request) {
  try {
    const user = await requireCmsUser();
    const brand = brandValue(new URL(request.url).searchParams.get("brand"));
    assertBrand(user, brand);
    return cmsJson(await listVocabulary(brand));
  } catch (error) { return cmsFailure(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const body = await readJson(request);
    const brand = brandValue(body.brand);
    assertBrand(user, brand);
    const from = typeof body.from === "string" ? body.from.trim() : "";
    const to = typeof body.to === "string" ? body.to.trim() : "";
    if (!from || !to || from === to) throw new CmsError(422, "Name the tag to change and the tag to keep.");
    return cmsJson(await renameTagAcross(brand, from, to, user.id, body.confirm === true));
  } catch (error) { return cmsFailure(error); }
}
