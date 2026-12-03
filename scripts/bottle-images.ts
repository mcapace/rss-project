#!/usr/bin/env node
/**
 * Standard bottle shots for the public site. Every rating's legacy photograph
 * is fetched, its flat background lifted to transparency (a flood fill from the
 * edges, so a bottle on white, grey or any flat colour comes out clean; a bottle
 * in a scene is left as photographed), trimmed, and set in the same 3:4 frame at
 * 480 by 640, stored as WebP under public/bottles/<slug>.webp in the media
 * bucket with a manifest beside it. Dry-run by default.
 *
 *   node --import tsx scripts/bottle-images.ts --brand wa --limit 100
 *   node --import tsx scripts/bottle-images.ts --brand wa --apply
 *
 * Apply needs AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, S3_BUCKET.
 */
import { parseArgs } from "node:util";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { SHOT_VERSION, sourceCandidates, standardShot } from "../src/lib/cms/bottle-shot";
import { brandFlag, connectReader } from "./lib/target";

/** The treatment lives in src/lib/cms/bottle-shot.ts, shared with the CMS; re-exported for the scripts and tests that import it from here. */
export { liftBackground, matShare, opaqueBox, framedByMat, dropSpecks, SHOT_VERSION, standardShot, sourceCandidates } from "../src/lib/cms/bottle-shot";

const LEGACY_BASE: Record<string, string> = { wa: "https://whiskyadvocate.com", ws: "https://www.winespectator.com", ca: "https://www.cigaraficionado.com", mw: "https://www.marketwatch.com" };

/** The legacy site drops connections under load: three tries, a pause between them, a browser's user agent. */
async function fetchWithRetries(url: string, tries = 3): Promise<Buffer> {
  let last: unknown = null;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; WhiskyAdvocateBottleShots/1.0)", Accept: "image/*,*/*;q=0.8" }, signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) { last = error; if (attempt < tries) await new Promise(resolve => setTimeout(resolve, 1500 * attempt)); }
  }
  throw last instanceof Error ? last : new Error("fetch failed");
}

export async function runBottleImages(args: string[], log: (line: string) => void = console.log) {
  const { values } = parseArgs({ args, options: { brand: { type: "string", default: "wa" }, limit: { type: "string", default: "3000" }, apply: { type: "boolean", default: false }, help: { type: "boolean", default: false }, "development-target": { type: "string" } }, strict: true });
  if (values.help) { log("Usage: bottle-images --brand wa [--limit N] [--apply]"); return; }
  const brand = brandFlag(values.brand);
  const limit = Math.min(10000, Math.max(1, Number(values.limit) || 3000));
  const reader = connectReader();
  const bucket = process.env.S3_BUCKET;
  if (values.apply && !bucket) throw new Error("Apply needs S3_BUCKET and AWS credentials.");
  const s3 = values.apply ? new S3Client({ region: process.env.AWS_REGION || "us-east-1" }) : null;
  // Every published rating, a page of 1000 at a time (the API caps a single read at 1000 rows).
  const data: { document_id: string; cms_documents: unknown }[] = [];
  for (let from = 0; from < limit * 4; from += 1000) {
    const page = await reader.from("cms_ratings").select("document_id,cms_documents!inner(slug,metadata,publication_state)").eq("brand", brand).eq("cms_documents.publication_state", "published").order("document_id").range(from, from + 999);
    if (page.error) throw new Error(`Could not read ratings: ${page.error.message}`);
    data.push(...((page.data ?? []) as { document_id: string; cms_documents: unknown }[]));
    if ((page.data ?? []).length < 1000) break;
  }
  const manifestKey = `public/bottles/${brand}/manifest.json`;
  let manifest: Record<string, { key: string; lifted: number; source: string; version?: number }> = {};
  if (s3 && bucket) { try { const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: manifestKey })); manifest = JSON.parse(await got.Body!.transformToString()) as typeof manifest; } catch { manifest = {}; } }
  const summary = { mode: values.apply ? "apply" : "dry-run", brand, documents: 0, processed: 0, lifted: 0, skipped: 0, failures: [] as string[] };
  for (const row of data as { document_id: string; cms_documents: { slug: string | null; metadata: Record<string, unknown> } | { slug: string | null; metadata: Record<string, unknown> }[] }[]) {
    if (summary.documents >= limit) break;
    const doc = Array.isArray(row.cms_documents) ? row.cms_documents[0] : row.cms_documents;
    const legacy = (doc?.metadata?.legacy_media ?? {}) as { thumb_file?: string };
    const raw = typeof legacy.thumb_file === "string" ? legacy.thumb_file : "";
    if (!raw || !doc?.slug) continue;
    if (doc.metadata?.bottle_shot) { summary.skipped += 1; continue; } // an editor set or removed this photo in the CMS: theirs wins
    if (manifest[doc.slug] && manifest[doc.slug].source === raw && manifest[doc.slug].version === SHOT_VERSION) { summary.skipped += 1; continue; }
    summary.documents += 1;
    if (!s3 || !bucket) continue;
    try {
      const url = raw.startsWith("http") ? raw : new URL(raw, LEGACY_BASE[brand]).toString();
      const [first, ...rest] = sourceCandidates(url);
      let bytes: Buffer;
      try { bytes = await fetchWithRetries(first, rest.length ? 1 : 3); } catch (error) { if (!rest.length) throw error; bytes = await fetchWithRetries(rest[0]); }
      const { webp, lifted } = await standardShot(bytes);
      const key = `public/bottles/${brand}/${doc.slug}.webp`;
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: webp, ContentType: "image/webp", CacheControl: "public, max-age=86400" }));
      manifest[doc.slug] = { key, lifted: Math.round(lifted * 100) / 100, source: raw, version: SHOT_VERSION };
      summary.processed += 1; if (lifted > 0.05) summary.lifted += 1;
      if (summary.processed % 100 === 0) await s3.send(new PutObjectCommand({ Bucket: bucket, Key: manifestKey, Body: JSON.stringify(manifest), ContentType: "application/json", CacheControl: "no-cache" }));
    } catch (failure) { summary.failures.push(`${doc.slug}: ${failure instanceof Error ? failure.message : "failed"}`); }
  }
  if (s3 && bucket) await s3.send(new PutObjectCommand({ Bucket: bucket, Key: manifestKey, Body: JSON.stringify(manifest), ContentType: "application/json", CacheControl: "no-cache" }));
  log(JSON.stringify({ ...summary, failures: summary.failures.slice(0, 40), failure_count: summary.failures.length }, null, 2));
}

if (/(?:^|[/\\])bottle-images\.(?:ts|js)$/.test(process.argv[1] ?? "")) {
  runBottleImages(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
}
