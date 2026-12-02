import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { listMagazineIssues } from "@/lib/cms/magazine-server";
import { brandValue } from "@/lib/cms/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = await requireCmsUser();
    const brand = brandValue(new URL(request.url).searchParams.get("brand"));
    assertBrand(user, brand);
    return cmsJson({ issues: await listMagazineIssues(brand) });
  } catch (error) { return cmsFailure(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const body = await readJson(request);
    const brand = brandValue(body.brand);
    assertBrand(user, brand);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) throw new CmsError(422, "An issue needs a name.");
    const year = body.year === null || body.year === "" || body.year === undefined ? null : Number(body.year);
    if (year !== null && (!Number.isInteger(year) || year < 1900 || year > 2100)) throw new CmsError(422, "Year must be between 1900 and 2100.");
    const { data, error } = await cmsDb().rpc("cms_save_magazine_issue", {
      p_brand: brand, p_id: typeof body.id === "string" ? body.id : null, p_name: name,
      p_season: typeof body.season === "string" ? body.season : "", p_year: year, p_on_sale: typeof body.on_sale === "string" && body.on_sale ? body.on_sale : null,
      p_cover: typeof body.cover_url === "string" ? body.cover_url : "", p_blurb: typeof body.blurb === "string" ? body.blurb : "",
      p_collage: typeof body.collage_url === "string" ? body.collage_url : "", p_digital: typeof body.digital_url === "string" ? body.digital_url : "",
      p_actor: user.id,
    });
    if (error) databaseError(error);
    return cmsJson({ issue: data });
  } catch (error) { return cmsFailure(error); }
}
