import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { sourceCandidates, standardShot } from "../../../../scripts/bottle-images";

/** A bottle drawn on a canvas: dark glass, a white label inside it and a white highlight running down its edge. */
async function bottle(background: { r: number; g: number; b: number; alpha: number }, mat = false) {
  const w = 300, h = 300;
  const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
    ${mat ? `<rect x="60" y="20" width="180" height="260" fill="#fafafa"/>` : ""}
    <rect x="120" y="40" width="60" height="220" fill="#1c3a1c"/>
    <rect x="124" y="140" width="52" height="70" fill="#ffffff"/>
    <rect x="120" y="60" width="6" height="60" fill="#f4f4f4"/>
  </svg>`;
  return sharp({ create: { width: w, height: h, channels: 4, background } }).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
}

async function pixels(webp: Buffer) {
  const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (fx: number, fy: number) => data[(Math.round(fy * (info.height - 1)) * info.width + Math.round(fx * (info.width - 1))) * 4 + 3];
  return { info, at };
}

describe("standard bottle shot", () => {
  it("keeps a white label and a highlight on a bottle that is already cut out", async () => {
    const shot = await standardShot(await bottle({ r: 0, g: 0, b: 0, alpha: 0 }));
    const { info, at } = await pixels(shot.webp);
    expect(info.width).toBe(480);
    expect(info.height).toBe(640);
    expect(shot.lifted).toBe(0);
    expect(at(0.5, 0.5)).toBeGreaterThan(240); // the label
    expect(at(0.5, 0.62)).toBeGreaterThan(240);
    expect(at(0.35, 0.25)).toBeGreaterThan(200); // the highlight down the left side
    expect(at(0.02, 0.5)).toBe(0);
  });

  it("lifts a flat white sweep but not the label inside the bottle", async () => {
    const shot = await standardShot(await bottle({ r: 255, g: 255, b: 255, alpha: 1 }));
    const { at } = await pixels(shot.webp);
    expect(shot.lifted).toBeGreaterThan(0.5);
    expect(at(0.02, 0.5)).toBe(0);
    expect(at(0.5, 0.55)).toBeGreaterThan(240);
  });

  it("lifts a light rectangle left behind a cut-out", async () => {
    const shot = await standardShot(await bottle({ r: 0, g: 0, b: 0, alpha: 0 }, true));
    const { at } = await pixels(shot.webp);
    expect(shot.lifted).toBeGreaterThan(0.2);
    expect(at(0.5, 0.55)).toBeGreaterThan(240);
    expect(at(0.5, 0.02)).toBe(0);
  });

  it("ignores a stray pixel and a crop hairline, so the bottle still fills its frame", async () => {
    const clean = await standardShot(await bottle({ r: 0, g: 0, b: 0, alpha: 0 }));
    const svg = `<svg width="300" height="300" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="1" height="1" fill="#fff" fill-opacity="0.1"/><rect x="2" y="0" width="1" height="300" fill="#888"/></svg>`;
    const messy = await sharp(await bottle({ r: 0, g: 0, b: 0, alpha: 0 })).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
    const shot = await standardShot(messy);
    const box = async (webp: Buffer) => (await sharp(webp).trim({ threshold: 8 }).toBuffer({ resolveWithObject: true })).info;
    expect((await box(shot.webp)).width).toBe((await box(clean.webp)).width);
  });

  it("tries the full-size WordPress original before the thumbnail", () => {
    expect(sourceCandidates("https://x.test/a/b-300x300.jpg")).toEqual(["https://x.test/a/b.jpg", "https://x.test/a/b-300x300.jpg"]);
    expect(sourceCandidates("/files/galleries/A_300.png")).toEqual(["/files/galleries/A_300.png"]);
  });
});
