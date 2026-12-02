import { after } from "next/server";
import { createHash } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError } from "@/lib/cms/access";
import { getCmsDocument } from "@/lib/cms/documents-server";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { IMPORTED_GALLERY_ID, registerLibraryImage, sniffImageType } from "@/lib/cms/library-import";
import { publicUrl } from "@/lib/cms/media-library-server";
import type { CmsDocument, CmsJsonObject } from "@/lib/cms/types";
import { describeImage } from "@/lib/editorial/server/assist";
import { detectFocalPoint, renderRendition, RENDITION_WIDTHS } from "@/lib/media/renditions";
import { getS3Client } from "@/lib/s3";

export const runtime = "nodejs";
const MAX_BYTES = 20 * 1024 * 1024;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };

type Context = { params: Promise<{ id: string }> };

/** Stores an editor's image with the story and in the media library. */
export async function POST(request: Request, context: Context) {
  try {
    assertSameOrigin(request);
    const user = await requireCmsUser();
    const { id } = await context.params;
    const current = await getCmsDocument(id, user);
    const form = await request.formData();
    const revision = Number(form.get("expected_revision"));
    const uploaded = form.get("file");
    if (!Number.isInteger(revision) || revision < 1) throw new CmsError(422, "Save requires the version you opened.");
    if (!(uploaded instanceof File) || uploaded.size < 1) throw new CmsError(422, "Choose an image.");
    if (uploaded.size > MAX_BYTES) throw new CmsError(422, "Images must be 20 MB or smaller.");
    const bytes = Buffer.from(await uploaded.arrayBuffer());
    const declared = (uploaded.type || "").toLowerCase().split(";")[0].trim();
    const type = EXT[declared] ? declared : sniffImageType(bytes) ?? "";
    const ext = EXT[type];
    if (!ext) throw new CmsError(422, "Use a JPEG, PNG, GIF, WebP, or AVIF image.");
    const bucket = process.env.S3_BUCKET;
    if (!bucket) throw new CmsError(503, "Image storage has not been connected yet.", "setup_required");
    const sha = createHash("sha256").update(bytes).digest("hex");
    const key = `cms/legacy/${current.brand}/${sha}.${ext}`;
    await getS3Client().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: type, CacheControl: "public, max-age=31536000, immutable" }));
    const renditions: Record<string, string> = {};
    let focal = { x: 0.5, y: 0.5 };
    try {
      focal = await detectFocalPoint(bytes);
      for (const width of RENDITION_WIDTHS) {
        for (const format of ["webp", "avif"] as const) {
          const rendition = await renderRendition(bytes, { width, format, focal });
          const renditionKey = `cms/legacy/${current.brand}/${sha}-${width}.${format}`;
          await getS3Client().send(new PutObjectCommand({ Bucket: bucket, Key: renditionKey, Body: rendition.body, ContentType: rendition.contentType, CacheControl: "public, max-age=31536000, immutable" }));
          renditions[`${width}.${format}`] = renditionKey;
        }
      }
    } catch (failure) {
      console.error("[cms/image] renditions", failure instanceof Error ? failure.message : failure);
    }
    const alt = String(form.get("alt") || "").slice(0, 500);
    const fileName = (uploaded.name || `image.${ext}`).split(/[/\\]/).pop() || `image.${ext}`;
    await registerLibraryImage(cmsDb(), { brand: current.brand, fileName, mime: type, sourceUrl: `cms://uploads/${sha}`, sha256: sha, s3Key: key, bytes: bytes.length, alt });
    const media = Array.isArray(current.metadata.media) ? [...(current.metadata.media as CmsJsonObject[])] : [];
    if (!media.some(item => item.sha256 === sha)) {
      media.push({ s3_key: key, sha256: sha, file: fileName, source_url: `cms://uploads/${sha}`, alt, caption: "", credit: "", focal, renditions, is_lead: !media.some(item => item.is_lead === true) });
    }
    const { data, error } = await cmsDb().rpc("cms_save_document", {
      p_document_id: id, p_expected_revision: revision, p_patch: { metadata: { media } }, p_actor: user.id,
    });
    if (error) databaseError(error);
    const shown = publicUrl(key);
    if (shown && process.env.ANTHROPIC_API_KEY) {
      const absolute = new URL(shown, request.url).toString();
      after(() => describeImage(absolute, { brand: current.brand, document_title: current.title, caption: alt }).then(async vision => {
        await cmsDb().from("cms_media_files").update({ ai: vision, seo_description: vision.description, seo_alt: alt || vision.description.slice(0, 180) }).eq("brand", current.brand).eq("source_gallery_id", IMPORTED_GALLERY_ID).eq("sha256", sha);
      }).catch(failure => console.error("[cms/image] description", failure instanceof Error ? failure.message : failure)));
    }
    return cmsJson({ document: data as CmsDocument });
  } catch (error) { return cmsFailure(error); }
}
