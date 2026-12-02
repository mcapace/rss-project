import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, readJson } from "@/lib/cms/access";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { magazineIssueFields } from "@/lib/cms/magazine";
import { listMagazineIssues, saveMagazineIssue } from "@/lib/cms/magazine-server";
import { brandValue } from "@/lib/cms/validation";

export const runtime = "nodejs";

/** Every magazine issue of the editor's publications (or one: ?brand=wa), newest first, with counts. */
export async function GET(request: Request) {
  try {
    const user = await requireCmsUser();
    const param = new URL(request.url).searchParams.get("brand");
    const brands = param ? [brandValue(param)] : user.brands;
    for (const brand of brands) assertBrand(user, brand);
    return cmsJson({ issues: await listMagazineIssues(brands) });
  } catch (error) { return cmsFailure(error); }
}

/** Create an issue. Body: { brand, name?, season?, year?, on_sale?, cover_url?, blurb?, collage_url?, digital_url? }. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const body = await readJson(request, 32_000);
    const brand = brandValue(body.brand);
    assertBrand(user, brand);
    return cmsJson({ issue: await saveMagazineIssue(brand, null, magazineIssueFields(body), user.id) }, 201);
  } catch (error) { return cmsFailure(error); }
}
