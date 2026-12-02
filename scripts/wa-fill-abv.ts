/**
 * Fill metadata.rating.abv from titles such as "Ardbeg 10 year old, 46%".
 * Dry run by default. Saves through cms_save_document only with
 * --apply --development-target HOST.
 *
 * node --import tsx scripts/wa-fill-abv.ts
 */
import { connectReader, connectTarget } from "./lib/target";
import { abvFromTitle } from "../src/lib/wa/punch";

async function main() {
  if (!process.env.CMS_IMPORT_SUPABASE_URL) {
    console.log("Set CMS_IMPORT_SUPABASE_URL to scan rating titles. Nothing is written on a dry run.");
    return;
  }
  const reader = connectReader();
  const apply = process.argv.includes("--apply");
  const writer = apply ? connectTarget({ apply: true, "development-target": process.argv[process.argv.indexOf("--development-target") + 1] }) : null;
  let filled = 0, missed = 0;
  for (let from = 0; ; from += 500) {
    const { data, error } = await reader.from("cms_documents").select("id,title,revision,metadata").eq("brand", "wa").in("kind", ["rating", "product_review"]).order("id").range(from, from + 499);
    if (error) throw new Error(error.message);
    const page = data || [];
    for (const row of page) {
      const rating = row.metadata && typeof row.metadata === "object" ? { ...(row.metadata as { rating?: Record<string, unknown> }).rating } : {};
      if (typeof rating.abv === "number") continue;
      const abv = abvFromTitle(row.title || "");
      if (abv == null) { missed += 1; console.log(`Could not read ABV: ${row.title}`); continue; }
      filled += 1;
      if (writer) {
        const metadata = { ...(row.metadata as object), rating: { ...rating, abv } };
        const { error: saveError } = await writer.rpc("cms_save_document", { p_document_id: row.id, p_expected_revision: row.revision, p_patch: { metadata }, p_actor: "abv-fill" });
        if (saveError) console.log(`Could not save ${row.title}: ${saveError.message}`);
      }
    }
    if (page.length < 500) break;
  }
  console.log(`${filled} titles have an ABV. ${missed} could not be read.${apply ? "" : " Dry run: nothing was saved."}`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
