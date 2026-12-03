"use client";

import { useRef, useState } from "react";
import { ImageIcon, Trash2, Upload } from "lucide-react";
import type { CmsDocument, CmsJsonObject } from "@/lib/cms/types";
import { BOTTLE_PHOTO_BASE, ratingImage } from "@/lib/wa/punch";
import { useEditorial } from "./EditorialProvider";
import { Button, Field } from "./ui";

/** Publications whose pages show bottle photos (the brands /api/wa/bottle serves). */
const PHOTO_BRANDS = new Set(["wa"]);

/**
 * The bottle photo a rating shows on the public site, beside its score. An editor uploads one, or picks an image
 * already in the rating's media; the server draws the standard shot (background lifted, set in the same 3:4 frame as
 * every other rating) and it is live at once. Saves on its own, without touching unsaved edits.
 */
export function BottlePhotoField({ document, media, onSaved }: { document: CmsDocument; media: CmsJsonObject[]; onSaved: (document: CmsDocument) => void }) {
  const { data, toast } = useEditorial();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "media" | "remove" | null>(null);
  const [override, setOverride] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  if (!PHOTO_BRANDS.has(document.brand)) return null;

  const image = ratingImage(document.slug || "", document.metadata);
  const shown = override ?? (image ? `/api/wa/bottle/${image.slice(BOTTLE_PHOTO_BASE.length)}` : null);
  const has = !!shown && broken !== shown;
  const stored = media.map((item, index) => ({ item, index })).filter(({ item }) => typeof item.s3_key === "string" && item.s3_key);
  const ready = !!document.slug;

  async function change(source: { file: File } | { mediaIndex: number } | null, kind: "upload" | "media" | "remove") {
    setBusy(kind);
    try {
      const result = await data.setBottleShot(document.id, source, document.revision);
      setOverride(result.preview);
      setBroken(null);
      onSaved(result.document);
      toast(source ? "Bottle photo set. It shows on the rating page now." : "Bottle photo removed from the rating page.", "success");
    } catch (failure) {
      toast(failure instanceof Error ? failure.message : "The bottle photo could not be changed.", "error");
    } finally { setBusy(null); }
  }

  const hint = !ready ? "Save the rating with a URL first; the photo is stored under it."
    : has ? "Shown on the rating page, in finder results and in Rated this week."
    : "No photo yet. Upload one: the background is lifted and it is framed like every other bottle.";
  return <div style={{ marginBottom: 12 }}><Field label="Bottle photo" htmlFor="ed-bottle-photo" hint={hint}>
    <div style={{ display: "grid", gridTemplateColumns: "72px 1fr", gap: 12, alignItems: "center" }}>
      <div style={{ aspectRatio: "3 / 4", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", display: "grid", placeItems: "center", overflow: "hidden" }}>
        {has
          // eslint-disable-next-line @next/next/no-img-element -- a redirect to a signed S3 link, not an optimizable asset
          ? <img src={shown as string} alt={`Bottle photo for ${document.title}`} style={{ width: "100%", height: "100%", objectFit: "contain" }} onError={() => setBroken(shown)} />
          : <ImageIcon size={20} aria-hidden style={{ color: "var(--muted)" }} />}
      </div>
      <div style={{ display: "grid", gap: 6, justifyItems: "start" }}>
        <input id="ed-bottle-photo" ref={input} type="file" accept="image/jpeg,image/png,image/gif,image/webp,image/avif" hidden onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void change({ file }, "upload");
        }} />
        <Button size="sm" icon={Upload} disabled={!!busy || !ready} onClick={() => input.current?.click()}>{busy === "upload" ? "Drawing the shot…" : has ? "Replace photo" : "Upload photo"}</Button>
        {stored.length > 0 && <select className="ed-input" aria-label="Use an image from this rating's media" disabled={!!busy || !ready} value="" onChange={event => { if (event.target.value !== "") void change({ mediaIndex: Number(event.target.value) }, "media"); }}>
          <option value="">{busy === "media" ? "Drawing the shot…" : "Use an image from Media…"}</option>
          {stored.map(({ item, index }) => <option key={index} value={index}>{typeof item.file === "string" && item.file ? item.file : `Image ${index + 1}`}</option>)}
        </select>}
        {has && <Button size="sm" variant="subtle" icon={Trash2} disabled={!!busy} onClick={() => { if (window.confirm("Take the bottle photo off the rating page?")) void change(null, "remove"); }}>{busy === "remove" ? "Removing…" : "Remove"}</Button>}
      </div>
    </div>
  </Field></div>;
}
