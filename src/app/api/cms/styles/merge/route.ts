import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { mergeStyleAcross } from "@/lib/cms/finish-server";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { brandValue } from "@/lib/cms/validation";
import { STYLE_MERGES } from "@/lib/wa/punch";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET() {
  return cmsJson({ proposed: STYLE_MERGES });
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
    if (!from || !to || from === to) throw new CmsError(422, "Name the style to merge and the style to keep.");
    return cmsJson(await mergeStyleAcross(brand, from, to, user.id, body.confirm === true));
  } catch (error) { return cmsFailure(error); }
}
