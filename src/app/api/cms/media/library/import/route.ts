import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertBrand, assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { importDocumentImages } from "@/lib/cms/library-import-server";
import { brandValue } from "@/lib/cms/validation";

export const runtime = "nodejs";

/** Copies pictures from the newest stories into the media library. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const body = await readJson(request);
    const brand = brandValue(body.brand);
    assertBrand(user, brand);
    return cmsJson(await importDocumentImages(brand));
  } catch (error) {
    if (error instanceof CmsError) return cmsFailure(error);
    return cmsFailure(error);
  }
}
