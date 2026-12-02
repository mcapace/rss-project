import "server-only";
import { cmsDb } from "./db";
import { catalogFromMediaItem, registerLibraryImage } from "./library-import";
import type { CmsBrand } from "./types";

export type LibraryImportResult = {
  scanned: number;
  registered: number;
  already: number;
  skipped: number;
  failures: string[];
};

/**
 * Records pictures already attached to the most recently updated documents in the media library.
 * Files already stored under their content hash are left as they are.
 */
export async function importDocumentImages(brand: CmsBrand, limit = 300): Promise<LibraryImportResult> {
  const db = cmsDb();
  const { data, error } = await db.from("cms_documents").select("id,title,metadata").eq("brand", brand).order("updated_at", { ascending: false }).limit(Math.min(1000, Math.max(1, limit)));
  if (error) throw new Error(error.message);
  const result: LibraryImportResult = { scanned: 0, registered: 0, already: 0, skipped: 0, failures: [] };
  for (const document of (data ?? []) as { id: string; title: string; metadata: { media?: unknown; lead_image?: unknown } }[]) {
    result.scanned += 1;
    const metadata = document.metadata && typeof document.metadata === "object" ? document.metadata : {};
    const media = Array.isArray(metadata.media) ? metadata.media : [];
    const lead = metadata.lead_image && typeof metadata.lead_image === "object" ? [metadata.lead_image] : [];
    const items = [...media, ...lead].filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item));
    if (!items.length) { result.skipped += 1; continue; }
    for (const item of items) {
      const input = catalogFromMediaItem(brand, item);
      if (!input) { result.skipped += 1; continue; }
      try {
        const registered = await registerLibraryImage(db, input);
        if (registered.registered) result.registered += 1;
        else result.already += 1;
      } catch (failure) {
        if (result.failures.length < 20) result.failures.push(`${document.title || document.id}: ${failure instanceof Error ? failure.message : "failed"}`);
      }
    }
  }
  return result;
}
