#!/usr/bin/env node
/**
 * Records story pictures in the CMS media library (the New images gallery).
 * A file already copied to S3 is marked stored. A file that only has an old-site
 * address is marked pending. Dry-run by default; writes only to the development
 * database named by --development-target.
 *
 *   node --import tsx scripts/wa-import-new-images.ts --brand wa [--limit 500]
 *   node --import tsx scripts/wa-import-new-images.ts --brand wa --apply --development-target <host>
 */
import { parseArgs } from "node:util";
import { catalogFromMediaItem, registerLibraryImage } from "../src/lib/cms/library-import";
import { brandFlag, connectReader, connectTarget } from "./lib/target";

type Row = { id: string; title: string; metadata: { media?: unknown; lead_image?: unknown } | null };

export async function runImportNewImages(args: string[], log: (line: string) => void = console.log) {
  const { values } = parseArgs({ args, options: {
    brand: { type: "string", default: "wa" }, limit: { type: "string", default: "500" },
    apply: { type: "boolean", default: false }, "development-target": { type: "string" }, help: { type: "boolean", default: false },
  }, strict: true });
  if (values.help) { log("Usage: wa-import-new-images --brand wa [--limit N] [--apply --development-target HOST]"); return; }
  const brand = brandFlag(values.brand);
  const limit = Math.min(5000, Math.max(1, Number(values.limit) || 500));
  const reader = connectReader();
  const writer = connectTarget(values);
  const summary = { mode: writer ? "development-apply" : "dry-run", brand, scanned: 0, candidates: 0, registered: 0, already: 0, failures: [] as string[] };
  let after = "00000000-0000-0000-0000-000000000000";
  const rows: Row[] = [];
  while (rows.length < limit) {
    const { data, error } = await reader.from("cms_documents").select("id,title,metadata").eq("brand", brand).gt("id", after).order("id").limit(100);
    if (error) throw new Error(`Could not read documents: ${error.message}`);
    const page = (data ?? []) as Row[];
    if (!page.length) break;
    after = page[page.length - 1].id;
    rows.push(...page);
  }
  for (const document of rows.slice(0, limit)) {
    summary.scanned += 1;
    const metadata = document.metadata && typeof document.metadata === "object" ? document.metadata : {};
    const media = Array.isArray(metadata.media) ? metadata.media : [];
    const lead = metadata.lead_image && typeof metadata.lead_image === "object" ? [metadata.lead_image] : [];
    for (const item of [...media, ...lead]) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const input = catalogFromMediaItem(brand, item as Record<string, unknown>);
      if (!input) continue;
      summary.candidates += 1;
      if (!writer) continue;
      try {
        const result = await registerLibraryImage(writer, input);
        if (result.registered) summary.registered += 1; else summary.already += 1;
      } catch (failure) {
        if (summary.failures.length < 40) summary.failures.push(`${document.id}: ${failure instanceof Error ? failure.message : "failed"}`);
      }
    }
  }
  log(JSON.stringify(summary, null, 2));
  return summary;
}

if (/(?:^|[/\\])wa-import-new-images\.(?:ts|js)$/.test(process.argv[1] ?? "")) {
  runImportNewImages(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : "Import failed."); process.exitCode = 1; });
}
