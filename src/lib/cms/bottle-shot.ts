// No "server-only" marker: scripts/bottle-images.ts loads this under plain Node, and the CMS's bottle-photo route uses it.
import sharp from "sharp";

/**
 * The standard bottle shot every rating uses on the public site: a flat background lifted to transparency (a flood
 * fill from the edges, so a bottle on white, grey or any flat colour comes out clean; a bottle in a scene is left as
 * photographed), trimmed, and set in the same 3:4 frame at 480 by 640 as WebP.
 */
const FRAME = { w: 480, h: 640, pad: 24 };

/** Lift a flat background: flood from the edges over pixels close to the corner colour; returns the share removed. */
export function liftBackground(data: Buffer, width: number, height: number, tolerance = 54): number {
  const px = (x: number, y: number) => (y * width + x) * 4;
  const corners = [px(0, 0), px(width - 1, 0), px(0, height - 1), px(width - 1, height - 1)];
  const bg = [0, 1, 2].map(c => Math.round(corners.reduce((a, i) => a + data[i + c], 0) / 4));
  const spread = corners.reduce((m, i) => Math.max(m, Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2])), 0);
  if (spread > tolerance) return 0; // the corners disagree: a scene, not a flat sweep
  const close = (i: number) => Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) <= tolerance;
  const seen = new Uint8Array(width * height); const stack: number[] = [];
  for (let x = 0; x < width; x++) { stack.push(x, (height - 1) * width + x); }
  for (let y = 0; y < height; y++) { stack.push(y * width, y * width + width - 1); }
  let removed = 0;
  while (stack.length) {
    const p = stack.pop() as number; if (seen[p]) continue; seen[p] = 1;
    if (!close(p * 4)) continue;
    data[p * 4 + 3] = 0; removed++;
    const x = p % width, y = (p - x) / width;
    if (x > 0) stack.push(p - 1); if (x < width - 1) stack.push(p + 1); if (y > 0) stack.push(p - width); if (y < height - 1) stack.push(p + width);
  }
  // Soften the cut edge: a pixel next to a removed one fades by how close it is to the background colour.
  for (let p = 0; p < width * height; p++) {
    if (data[p * 4 + 3] === 0) continue;
    const x = p % width, y = (p - x) / width;
    const edge = (x > 0 && data[(p - 1) * 4 + 3] === 0) || (x < width - 1 && data[(p + 1) * 4 + 3] === 0) || (y > 0 && data[(p - width) * 4 + 3] === 0) || (y < height - 1 && data[(p + width) * 4 + 3] === 0);
    if (!edge) continue;
    const d = Math.abs(data[p * 4] - bg[0]) + Math.abs(data[p * 4 + 1] - bg[1]) + Math.abs(data[p * 4 + 2] - bg[2]);
    data[p * 4 + 3] = Math.round(255 * Math.min(1, d / (tolerance * 2)));
  }
  return removed / (width * height);
}

/** Share of the frame that is an opaque near-white or light-grey pixel. */
export function matShare(data: Buffer, width: number, height: number): number {
  const n = width * height;
  let mat = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4, r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
    if (a < 16) continue;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (min >= 198 && max - min <= 22) mat++;
  }
  return mat / n;
}

/** The bounding box of the visible pixels, or null when there are none. */
export function opaqueBox(data: Buffer, width: number, height: number) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] < 16) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/**
 * A cut-out that still has a white or grey rectangle behind the bottle: nearly the whole edge of the visible area is
 * light and neutral. A bottle that was cut out cleanly touches that edge only at its cap, base and shoulders.
 */
export function framedByMat(data: Buffer, width: number, box: { x0: number; y0: number; x1: number; y1: number }): boolean {
  let total = 0, light = 0;
  const check = (x: number, y: number) => {
    const i = (y * width + x) * 4; total++;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (data[i + 3] >= 16 && Math.min(r, g, b) >= 198 && Math.max(r, g, b) - Math.min(r, g, b) <= 22) light++;
  };
  for (let x = box.x0; x <= box.x1; x++) { check(x, box.y0); check(x, box.y1); }
  for (let y = box.y0 + 1; y < box.y1; y++) { check(box.x0, y); check(box.x1, y); }
  return total > 0 && light / total >= 0.8;
}

/**
 * Clear what is not the product: stray pixels and the hairline edges of an old crop, which would otherwise stop the
 * trim and leave the bottle small in its frame. A visible patch is kept when it is a real part of the picture (a
 * box, a second bottle); a speck or a line one or two pixels thin that is not joined to the bottle goes.
 */
export function dropSpecks(data: Buffer, width: number, height: number): number {
  const n = width * height;
  const label = new Int32Array(n).fill(-1);
  const parts: { area: number; x0: number; y0: number; x1: number; y1: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || data[start * 4 + 3] < 16) continue;
    const id = parts.length;
    const part = { area: 0, x0: width, y0: height, x1: -1, y1: -1 };
    label[start] = id; stack.push(start);
    while (stack.length) {
      const p = stack.pop() as number;
      const x = p % width, y = (p - x) / width;
      part.area++;
      if (x < part.x0) part.x0 = x; if (x > part.x1) part.x1 = x; if (y < part.y0) part.y0 = y; if (y > part.y1) part.y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if ((dx || dy) && nx >= 0 && ny >= 0 && nx < width && ny < height) {
          const q = ny * width + nx;
          if (label[q] === -1 && data[q * 4 + 3] >= 16) { label[q] = id; stack.push(q); }
        }
      }
    }
    parts.push(part);
  }
  if (parts.length < 2) return 0;
  const largest = Math.max(...parts.map(part => part.area));
  const drop = parts.map(part => {
    const thin = Math.min(part.x1 - part.x0, part.y1 - part.y0) < 3;
    return part.area < Math.max(24, largest * 0.004) || (thin && part.area < largest * 0.05);
  });
  let removed = 0;
  for (let p = 0; p < n; p++) {
    if (label[p] >= 0 && drop[label[p]]) { data[p * 4 + 3] = 0; removed++; }
  }
  // Faint pixels never join a part, yet they still stop the trim: clear them too.
  for (let p = 0; p < n; p++) if (data[p * 4 + 3] > 0 && data[p * 4 + 3] < 16) data[p * 4 + 3] = 0;
  return removed;
}

/** Bump when the treatment changes, so the next run redraws every stored shot. */
export const SHOT_VERSION = 3;

/**
 * The standard shot. A photograph on a flat sweep has the sweep lifted. A cut-out (a transparent PNG) is kept as it
 * is, unless a light rectangle was left behind the bottle, which is lifted the same way inside that rectangle. Light
 * pixels inside the bottle (glass highlights, a white label) are never touched, because the lift only spreads in from
 * the edge over the background colour.
 */
export async function standardShot(bytes: Buffer): Promise<{ webp: Buffer; lifted: number; before: number; after: number }> {
  const base = sharp(bytes, { failOn: "none" }).rotate().ensureAlpha();
  const { data, info } = await base.raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const before = matShare(data, width, height);
  const corner = (x: number, y: number) => data[(y * width + x) * 4 + 3] > 16;
  const cornersOpaque = [corner(0, 0), corner(width - 1, 0), corner(0, height - 1), corner(width - 1, height - 1)].filter(Boolean).length >= 3;
  let lifted = 0;
  if (cornersOpaque) lifted = liftBackground(data, width, height, 36);
  else {
    const box = opaqueBox(data, width, height);
    if (box && framedByMat(data, width, box)) {
      const w = box.x1 - box.x0 + 1, h = box.y1 - box.y0 + 1;
      const region = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++) data.copy(region, y * w * 4, ((box.y0 + y) * width + box.x0) * 4, ((box.y0 + y) * width + box.x0 + w) * 4);
      lifted = liftBackground(region, w, h, 36) * (w * h) / (width * height);
      for (let y = 0; y < h; y++) region.copy(data, ((box.y0 + y) * width + box.x0) * 4, y * w * 4, (y + 1) * w * 4);
    }
  }
  dropSpecks(data, width, height);
  const after = matShare(data, width, height);
  const cut = await sharp(data, { raw: { width, height, channels: 4 } }).trim({ threshold: 8 }).png().toBuffer({ resolveWithObject: true });
  const target = { width: FRAME.w - FRAME.pad * 2, height: FRAME.h - FRAME.pad * 2 };
  const scale = Math.min(target.width / cut.info.width, target.height / cut.info.height);
  let fit = sharp(cut.data).resize({ ...target, fit: "inside", kernel: "lanczos3" });
  if (scale > 1.25) fit = fit.sharpen({ sigma: 0.6 }); // a small thumbnail drawn larger: put back a little edge
  const fitted = await fit.png().toBuffer();
  const webp = await sharp({ create: { width: FRAME.w, height: FRAME.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: fitted, gravity: "centre" }]).webp({ quality: 88, alphaQuality: 100, smartSubsample: true }).toBuffer();
  return { webp, lifted, before, after };
}

/** WordPress sizes ("name-300x300.jpg") point back at a larger original: try that first. */
export function sourceCandidates(url: string): string[] {
  const larger = url.replace(/-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp))$/i, "$1");
  return larger !== url ? [larger, url] : [url];
}
