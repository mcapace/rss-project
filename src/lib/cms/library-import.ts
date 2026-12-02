import { createHash } from "node:crypto";

/** Gallery the CMS Media page uses for pictures that were not in the Morweb dump. */
export const IMPORTED_GALLERY_ID = "cms-imported";

const BRANDS = new Set(["wa", "ws", "ca", "mw"]);
const KEY = /^cms\/legacy\/(wa|ws|ca|mw)\/([a-f0-9]{64})\.([a-z0-9]{2,5})$/;

export type LibraryImageInput = {
  brand: string;
  fileName: string;
  mime: string;
  sourceUrl: string;
  sha256?: string | null;
  s3Key?: string | null;
  bytes?: number | null;
  alt?: string;
  title?: string;
};

export type LibraryFileRow = {
  brand: string;
  source_gallery_id: string;
  source_file_id: string;
  file_name: string;
  title: string;
  alt: string;
  mime: string;
  bytes: number | null;
  source_url: string;
  status: "stored" | "pending";
  sha256: string | null;
  s3_key: string | null;
  stored_bytes: number | null;
  stored_at: string | null;
  uploaded_at: string;
  error: null;
};

/** A file name safe to store: the last path segment, with control characters removed. */
export function libraryFileName(name: string, fallback: string): string {
  const base = (name.split(/[/\\]/).pop() || "").trim().replace(/[^\w.\- ()+,]+/g, "").slice(0, 180);
  return base || fallback;
}

export function importedGallery(brand: string) {
  return {
    brand,
    source_gallery_id: IMPORTED_GALLERY_ID,
    name: "Imported",
    title: "New images",
    description: "Pictures added after the Morweb library: story images, editor uploads, and files copied from the old site.",
  };
}

/**
 * One library row for a picture. A copy already in the content-addressed store is marked stored.
 * A picture that only has an address on the old site is marked pending so the gallery import can fetch it.
 */
export function libraryFile(image: LibraryImageInput, now = new Date().toISOString()): { gallery: ReturnType<typeof importedGallery>; file: LibraryFileRow } | null {
  if (!BRANDS.has(image.brand)) return null;
  const key = KEY.exec(image.s3Key || "");
  const stored = Boolean(key && key[1] === image.brand);
  const sha = stored ? key![2] : image.sha256 && /^[a-f0-9]{64}$/.test(image.sha256) ? image.sha256 : null;
  const sourceUrl = (image.sourceUrl || "").trim() || (sha ? `cms://legacy/${sha}` : "");
  if (!sourceUrl) return null;
  const ext = stored ? key![3] : "jpg";
  const sourceFileId = stored ? key![2] : sha ?? createHash("sha256").update(sourceUrl).digest("hex");
  const mime = (image.mime || "").toLowerCase().split(";")[0].trim() || "image/jpeg";
  return {
    gallery: importedGallery(image.brand),
    file: {
      brand: image.brand,
      source_gallery_id: IMPORTED_GALLERY_ID,
      source_file_id: sourceFileId,
      file_name: libraryFileName(image.fileName, `${sourceFileId.slice(0, 12)}.${ext}`),
      title: (image.title || "").slice(0, 300),
      alt: (image.alt || "").slice(0, 500),
      mime,
      bytes: typeof image.bytes === "number" && image.bytes >= 0 ? Math.round(image.bytes) : null,
      source_url: sourceUrl.slice(0, 2000),
      status: stored ? "stored" : "pending",
      sha256: stored ? key![2] : null,
      s3_key: stored ? image.s3Key! : null,
      stored_bytes: stored && typeof image.bytes === "number" ? Math.round(image.bytes) : null,
      stored_at: stored ? now : null,
      uploaded_at: now,
      error: null,
    },
  };
}

/** A document media item, or a lead image, as a library input. Null when there is nothing to copy. */
export function catalogFromMediaItem(brand: string, item: Record<string, unknown>): LibraryImageInput | null {
  const sha = typeof item.sha256 === "string" ? item.sha256 : null;
  const key = typeof item.s3_key === "string" ? item.s3_key : null;
  const source = typeof item.source_url === "string" ? item.source_url : typeof item.url === "string" ? item.url : "";
  const file = typeof item.file === "string" ? item.file : "";
  if (!sha && !key && !source) return null;
  return {
    brand,
    fileName: file || (key ? key.split("/").pop() || "image" : source.split("/").pop() || "image"),
    mime: typeof item.mime === "string" ? item.mime : mimeFromName(file || key || source),
    sourceUrl: source,
    sha256: sha,
    s3Key: key,
    bytes: typeof item.stored_bytes === "number" ? item.stored_bytes : typeof item.bytes === "number" ? item.bytes : null,
    alt: typeof item.alt === "string" ? item.alt : "",
    title: typeof item.title === "string" ? item.title : "",
  };
}

function mimeFromName(name: string): string {
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(name)?.[1] || "").toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "avif") return "image/avif";
  return "image/jpeg";
}

/** The type a file's first bytes declare, when a browser label is missing or generic. */
export function sniffImageType(bytes: Uint8Array): string | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && /^avi[fs]$/.test(ascii(8, 12))) return "image/avif";
  return null;
}

type RowError = { message: string };
type LibraryQuery = PromiseLike<{ data: { source_file_id: string }[] | null; error: RowError | null }> & {
  eq(column: string, value: string): LibraryQuery;
  limit(count: number): LibraryQuery;
};
type LibraryDb = {
  from(table: string): {
    select(columns: string): LibraryQuery;
    upsert(row: object, options: { onConflict: string }): PromiseLike<{ error: RowError | null }>;
  };
};

export type LibraryRegisterResult = { registered: boolean; gallery: string; id: string | null; reason: string };

/** Adds the picture to the New images gallery unless this publication already has that file. */
export async function registerLibraryImage(db: { from(table: string): unknown }, image: LibraryImageInput): Promise<LibraryRegisterResult> {
  const tables = db as LibraryDb;
  const built = libraryFile(image);
  if (!built) return { registered: false, gallery: IMPORTED_GALLERY_ID, id: null, reason: "not an image the library can store" };
  if (built.file.sha256) {
    const { data, error } = await tables.from("cms_media_files").select("source_file_id").eq("brand", built.file.brand).eq("sha256", built.file.sha256).limit(1);
    if (error) throw new Error(error.message);
    if (data?.length) return { registered: false, gallery: IMPORTED_GALLERY_ID, id: data[0].source_file_id, reason: "already in the library" };
  }
  const gallery = await tables.from("cms_media_galleries").upsert(built.gallery, { onConflict: "brand,source_gallery_id" });
  if (gallery.error) throw new Error(gallery.error.message);
  const file = await tables.from("cms_media_files").upsert(built.file, { onConflict: "brand,source_gallery_id,source_file_id" });
  if (file.error) throw new Error(file.error.message);
  return { registered: true, gallery: IMPORTED_GALLERY_ID, id: built.file.source_file_id, reason: built.file.status === "stored" ? "stored" : "pending" };
}
