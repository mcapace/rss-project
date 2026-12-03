/**
 * Rebuild public/wa/ratings.json from published ratings.
 * Reports differences and writes only with --write --development-target HOST.
 *
 * node --import tsx scripts/wa-generate-ratings.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { connectReader, connectTarget } from "./lib/target";
import { ratingArchiveRow, ratingImage, type ArchiveRating } from "../src/lib/wa/punch";

const COLS = ["slug", "n", "c", "s", "p", "a", "pr", "by", "issue", "d", "sm", "sw", "ri", "li", "img", "w"] as const;
const current = JSON.parse(readFileSync("public/wa/ratings.json", "utf8")) as { cols: string[]; rows: unknown[][]; words?: string[] };
if (current.cols.join(",") !== COLS.join(",")) throw new Error("ratings.json columns differ from the finder.");

const currentImage = new Map(current.rows.map(row => [String(row[0]).toLowerCase(), String(row[current.cols.indexOf("img")] || "")] as const).filter(([, img]) => img));

function flag(name: string) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

async function published(): Promise<ArchiveRating[]> {
  const reader = connectReader();
  const rows: ArchiveRating[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await reader.from("cms_documents").select("slug,title,published_at,metadata")
      .eq("brand", "wa").eq("kind", "rating").eq("publication_state", "published")
      .not("published_at", "is", null).lte("published_at", new Date().toISOString())
      .order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = data || [];
    for (const row of page) {
      if (!row.slug) continue;
      const rating = row.metadata && typeof row.metadata === "object" ? (row.metadata as { rating?: Record<string, unknown> }).rating || {} : {};
      const num = (value: unknown) => typeof value === "number" ? value : undefined;
      rows.push(ratingArchiveRow({
        slug: row.slug, title: row.title || "", category: typeof rating.category === "string" ? rating.category : "",
        score: num(rating.score), price: num(rating.price), abv: num(rating.abv),
        producer: typeof rating.producer === "string" ? rating.producer : "", taster: typeof rating.taster === "string" ? rating.taster : "",
        issue: typeof rating.issue === "string" ? rating.issue : "", published: row.published_at || "",
        // The photo the CMS records; failing that, the one the file already shows, so a rebuild never drops a picture.
        image: ratingImage(row.slug, row.metadata) || currentImage.get(row.slug.toLowerCase()) || "",
      }));
    }
    if (page.length < 1000) break;
  }
  return rows;
}

const byIssue = (rows: { issue?: string }[]) => rows.reduce<Record<string, number>>((counts, row) => { const key = row.issue || "(none)"; counts[key] = (counts[key] || 0) + 1; return counts; }, {});

async function main() {
  console.log(`Current ratings.json has ${current.rows.length} rows.`);
  if (!process.env.CMS_IMPORT_SUPABASE_URL) {
    console.log("Set CMS_IMPORT_SUPABASE_URL and CMS_IMPORT_SERVICE_ROLE_KEY to compare the CMS.");
    return;
  }
  const fresh = await published();
  const issueAt = current.cols.indexOf("issue");
  const currentIssues = byIssue(current.rows.map(row => ({ issue: String(row[issueAt] || "") })));
  const nextIssues = byIssue(fresh);
  console.log(`CMS live ratings: ${fresh.length}. File: ${current.rows.length}.`);
  for (const name of new Set([...Object.keys(currentIssues), ...Object.keys(nextIssues)])) {
    if (currentIssues[name] !== nextIssues[name]) console.log(`  ${name}: file ${currentIssues[name] || 0}, CMS ${nextIssues[name] || 0}`);
  }
  if (!process.argv.includes("--write")) return;
  connectTarget({ apply: true, "development-target": flag("--development-target") });
  writeFileSync("public/wa/ratings.json", JSON.stringify({ cols: COLS, words: current.words || [], rows: fresh.map(row => COLS.map(key => row[key])) }));
  console.log("Wrote public/wa/ratings.json.");
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
