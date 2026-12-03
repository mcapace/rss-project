import { createHash } from "node:crypto";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { requireCmsUser } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError } from "@/lib/cms/access";
import { SHOT_VERSION, standardShot } from "@/lib/cms/bottle-shot";
import { getCmsDocument } from "@/lib/cms/documents-server";
import { cmsDb, databaseError } from "@/lib/cms/db";
import { cmsFailure, cmsJson } from "@/lib/cms/http";
import { sniffImageType } from "@/lib/cms/library-import";
import type { CmsDocument, CmsJsonObject } from "@/lib/cms/types";
import { getS3Client } from "@/lib/s3";
import { BOTTLE_PHOTO_BASE, ratingImage } from "@/lib/wa/punch";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * A rating's bottle photo on the public site. POST takes a new image (`file`) or one already in the rating's media
 * (`media_index`), draws the standard shot (background lifted, trimmed, 480 by 640 WebP) and stores it where
 * /api/wa/bottle/<slug> serves it; metadata.bottle_shot records it, so the live feed and the next ratings.json carry
 * the photo. DELETE takes the photo off the page. Either way the editor's choice wins over the legacy photograph:
 * scripts/bottle-images.ts never redraws a rating that has a bottle_shot.
 */
const BRANDS = new Set(["wa"]); // the brands /api/wa/bottle serves
const KINDS = new Set(["rating", "product_review"]);
const MAX_BYTES = 20 * 1024 * 1024;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };

type Context = { params: Promise<{ id: string }> };

function bucketName() {
  const bucket = process.env.S3_BUCKET;
  if (!bucket) throw new CmsError(503, "Image storage has not been connected yet.", "setup_required");
  return bucket;
}

/** The rating, checked: the editor may open it, it is one this site shows bottle photos for, and it has a saved address the photo is stored under. */
async function ratingFor(request: Request, context: Context) {
  assertSameOrigin(request);
  const user = await requireCmsUser();
  const { id } = await context.params;
  const current = await getCmsDocument(id, user);
  if (!KINDS.has(current.kind)) throw new CmsError(422, "Bottle photos are for ratings.");
  if (!BRANDS.has(current.brand)) throw new CmsError(422, "Bottle photos are not set up for this publication yet.");
  if (!current.slug || !/^[A-Za-z0-9._-]{1,200}$/.test(current.slug)) throw new CmsError(422, "Save the rating with a URL (letters, numbers and dashes) before adding a bottle photo.");
  return { user, current, slug: current.slug };
}

function checkRevision(current: CmsDocument, revision: unknown) {
  const expected = Number(revision);
  if (!Number.isInteger(expected) || expected < 1) throw new CmsError(422, "Save requires the version you opened.");
  if (expected !== current.revision) throw new CmsError(409, "Another editor saved a newer version. Reload before changing the bottle photo.", "revision_conflict");
}

/** Record the photo in the manifest scripts/bottle-images.ts keeps. A manifest that cannot be read is left alone, never replaced. */
async function updateManifest(bucket: string, brand: string, slug: string, entry: CmsJsonObject | null) {
  const key = `public/bottles/${brand}/manifest.json`;
  let manifest: Record<string, unknown> = {};
  try {
    const got = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    manifest = JSON.parse(await got.Body!.transformToString()) as Record<string, unknown>;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name !== "NoSuchKey" && name !== "NotFound") { console.error("[cms/bottle-shot] manifest unreadable", error instanceof Error ? error.message : error); return; }
  }
  if (entry) manifest[slug] = entry; else delete manifest[slug];
  await getS3Client().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(manifest), ContentType: "application/json", CacheControl: "no-cache" }));
}

async function save(id: string, revision: number, actor: string, metadata: CmsJsonObject) {
  const { data, error } = await cmsDb().rpc("cms_save_document", { p_document_id: id, p_expected_revision: revision, p_patch: { metadata }, p_actor: actor });
  if (error) databaseError(error);
  return data as CmsDocument;
}

/** The address the CMS previews the photo at (this host's /api/wa/bottle, with the photo's version). */
function previewOf(document: CmsDocument) {
  const image = ratingImage(document.slug || "", document.metadata);
  return image ? `/api/wa/bottle/${image.slice(BOTTLE_PHOTO_BASE.length)}` : null;
}

export async function POST(request: Request, context: Context) {
  try {
    const { user, current, slug } = await ratingFor(request, context);
    const form = await request.formData().catch(() => { throw new CmsError(422, "Choose an image."); });
    checkRevision(current, form.get("expected_revision"));
    const bucket = bucketName();
    const uploaded = form.get("file");
    const index = form.get("media_index");
    let bytes: Buffer;
    let source: string;
    let original: string;
    if (uploaded instanceof File && uploaded.size > 0) {
      if (uploaded.size > MAX_BYTES) throw new CmsError(422, "Images must be 20 MB or smaller.");
      bytes = Buffer.from(await uploaded.arrayBuffer());
      const declared = (uploaded.type || "").toLowerCase().split(";")[0].trim();
      const type = EXT[declared] ? declared : sniffImageType(bytes) ?? "";
      if (!EXT[type]) throw new CmsError(422, "Use a JPEG, PNG, GIF, WebP, or AVIF image.");
      const sha = createHash("sha256").update(bytes).digest("hex");
      original = `cms/legacy/${current.brand}/${sha}.${EXT[type]}`;
      // The original is kept beside the story images, so the shot can be drawn again if the treatment changes.
      await getS3Client().send(new PutObjectCommand({ Bucket: bucket, Key: original, Body: bytes, ContentType: type, CacheControl: "public, max-age=31536000, immutable" }));
      source = `cms://uploads/${sha}`;
    } else if (typeof index === "string" && /^\d{1,3}$/.test(index)) {
      const media = Array.isArray(current.metadata.media) ? (current.metadata.media as CmsJsonObject[]) : [];
      const item = media[Number(index)];
      if (!item || typeof item.s3_key !== "string" || !item.s3_key) throw new CmsError(422, "That image is not stored with this rating. Upload it instead.");
      const got = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: item.s3_key })).catch(() => null);
      if (!got?.Body) throw new CmsError(422, "That image could not be read from storage. Upload it instead.");
      bytes = Buffer.from(await got.Body.transformToByteArray());
      original = item.s3_key;
      source = typeof item.source_url === "string" && item.source_url ? item.source_url : `s3://${item.s3_key}`;
    } else {
      throw new CmsError(422, "Choose an image.");
    }
    let shot: Awaited<ReturnType<typeof standardShot>>;
    try { shot = await standardShot(bytes); } catch { throw new CmsError(422, "That image could not be read. Try a JPEG or PNG."); }
    const key = `public/bottles/${current.brand}/${slug}.webp`;
    await getS3Client().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: shot.webp, ContentType: "image/webp", CacheControl: "public, max-age=86400" }));
    const lifted = Math.round(shot.lifted * 100) / 100;
    await updateManifest(bucket, current.brand, slug, { key, lifted, source, version: SHOT_VERSION, cms: true });
    const document = await save(current.id, current.revision, user.id, {
      bottle_shot: { key, original, source, lifted, version: SHOT_VERSION, at: new Date().toISOString(), by: user.email },
    });
    return cmsJson({ document, preview: previewOf(document), lifted });
  } catch (error) { return cmsFailure(error); }
}

export async function DELETE(request: Request, context: Context) {
  try {
    const { user, current, slug } = await ratingFor(request, context);
    checkRevision(current, new URL(request.url).searchParams.get("expected_revision"));
    const bucket = bucketName();
    const key = `public/bottles/${current.brand}/${slug}.webp`;
    // Emptied rather than deleted (the site's storage key may write but not delete): /api/wa/bottle treats an empty
    // shot as none, so the page hides the picture at once, even where ratings.json still names it.
    await getS3Client().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: Buffer.alloc(0), ContentType: "image/webp", CacheControl: "no-cache" }));
    await updateManifest(bucket, current.brand, slug, null);
    // Recorded rather than erased: the legacy photograph stays on file but is no longer shown or redrawn.
    const document = await save(current.id, current.revision, user.id, { bottle_shot: { removed: true, at: new Date().toISOString(), by: user.email } });
    return cmsJson({ document, preview: null });
  } catch (error) { return cmsFailure(error); }
}
