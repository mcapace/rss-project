/** Shared rules for the Whisky Advocate punch list: styles, ABV, issues, review rows, and spreadsheet intake. */

export const AGAVE_STYLES = ["Tequila Blanco", "Tequila Reposado", "Tequila Añejo", "Tequila Extra Añejo", "Mezcal"] as const;

/** Near-duplicates an admin may merge. Nothing here is applied until an admin runs the merge. */
export const STYLE_MERGES: { from: string; to: string }[] = [
  { from: "Blended  Scotch Whisky", to: "Blended Scotch Whisky" },
  { from: "Bourbon/Tennessee", to: "Bourbon/Tennessee Whiskey" },
  { from: "American Malt", to: "American Malt Whiskey" },
  { from: "American Single Malt", to: "Single Malt American Whiskey" },
];

const AGAVE_HINT = /tequila|mezcal|agave/i;

export function collapseStyle(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** Collapse repeated spaces. Named near-duplicates stay in STYLE_MERGES until an admin merges them. */
export function canonicalStyle(name: string): string {
  return collapseStyle(name);
}

export function isAgaveStyle(name: string): boolean {
  return AGAVE_HINT.test(name) || (AGAVE_STYLES as readonly string[]).includes(name);
}

/** ABV typed into a title, such as "Ardbeg 10 year old, 46%" or "114 proof". */
export function abvFromTitle(title: string): number | null {
  const percent = /(\d{2}(?:\.\d+)?)\s*%/.exec(title);
  if (percent) {
    const value = Number(percent[1]);
    return value > 0 && value <= 80 ? value : null;
  }
  const proof = /(\d{2,3}(?:\.\d+)?)\s*proof/i.exec(title);
  if (proof) {
    const value = Number(proof[1]) / 2;
    return value > 0 && value <= 80 ? Math.round(value * 10) / 10 : null;
  }
  return null;
}

/** In publishing order: the Winter issue is the December issue of its year. */
const SEASONS = ["Spring", "Summer", "Fall", "Winter"];

/** "Fall 2026" becomes a season, a year, and a sort key (the database's cms_magazine_issue_sort_key). */
export function parseIssueName(name: string): { season: string | null; year: number | null; sort: number } {
  const year = /(\d{4})/.exec(name);
  const season = SEASONS.find(item => name.toLowerCase().includes(item.toLowerCase())) ?? null;
  const y = year ? Number(year[1]) : null;
  const seasonAt = season ? SEASONS.indexOf(season) + 1 : 0;
  return { season, year: y, sort: (y ?? 0) * 10 + seasonAt };
}

export type ArchiveRating = {
  slug: string; n: string; c: string; s: number; p: number; a: number; pr: string; by: string;
  issue: string; d: string; sm: number; sw: number; ri: number; li: number; img: string; w: string;
};

/** Where the public pages fetch a rating's bottle photo (/api/wa/bottle/<slug>); the same address ratings.json carries. */
export const BOTTLE_PHOTO_BASE = "https://rss-project-ten.vercel.app/api/wa/bottle/";

const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/**
 * A rating's bottle-photo address, or "" when it has none: set when an editor stored a photo from the CMS
 * (metadata.bottle_shot) or when the rating's legacy photograph was drawn (metadata.legacy_media.thumb_file), unless an
 * editor removed it. A photo stored from the CMS carries its time as a version, so a replaced photo is never served
 * from a cache.
 */
export function ratingImage(slug: string, metadata: unknown): string {
  const meta = objectOf(metadata);
  const shot = objectOf(meta.bottle_shot);
  if (shot.removed === true) return ""; // an editor took the photo off, legacy photograph included
  if (typeof shot.key === "string" && shot.key) {
    const at = typeof shot.at === "string" ? Date.parse(shot.at) : NaN;
    return BOTTLE_PHOTO_BASE + encodeURIComponent(slug) + (Number.isFinite(at) ? `?v=${at.toString(36)}` : "");
  }
  const legacy = objectOf(meta.legacy_media);
  return typeof legacy.thumb_file === "string" && legacy.thumb_file.trim() ? BOTTLE_PHOTO_BASE + encodeURIComponent(slug) : "";
}

export function ratingArchiveRow(input: {
  slug: string; title: string; category?: string; score?: number; price?: number; abv?: number;
  producer?: string; taster?: string; issue?: string; published?: string; image?: string;
}): ArchiveRating {
  const day = (input.published || "").slice(0, 10);
  return {
    slug: input.slug, n: input.title, c: input.category || "", s: input.score ?? 0, p: input.price ?? 0,
    a: input.abv ?? abvFromTitle(input.title) ?? 0, pr: input.producer || "", by: input.taster || "",
    issue: input.issue || "", d: day, sm: 0, sw: 0, ri: 0, li: 0, img: input.image || "", w: "",
  };
}

export function mergeLiveRatings<T extends { slug?: string }>(current: T[], incoming: T[]): T[] {
  const fresh = new Map<string, T>();
  for (const row of incoming) if (row.slug) fresh.set(row.slug.toLowerCase(), row);
  const kept = current.filter(row => !row.slug || !fresh.has(row.slug.toLowerCase()));
  return [...fresh.values(), ...kept];
}

export type ReviewCsvRow = {
  title: string; abv: number | null; price: number | null; score: number | null; style: string;
  taster: string; note: string; producer: string; line: number;
};

/** Most rows one spreadsheet import takes; larger guides go in more than one paste. */
export const REVIEW_CSV_MAX_ROWS = 500;

/**
 * A Buying Guide spreadsheet: a header row, then one review per row. Quoted cells may hold commas and line breaks
 * (tasting notes often do). An empty cell is "not given", never 0; ABV falls back to the title ("…, 46%"). Rows that
 * cannot be used are named in errors and left out.
 */
export function parseReviewCsv(text: string): { rows: ReviewCsvRow[]; errors: string[] } {
  const records = csvRecords(text.replace(/^\uFEFF/, ""));
  const errors: string[] = [];
  const nonEmpty = records.filter(record => record.cells.some(cell => cell.trim()));
  if (!nonEmpty.length) return { rows: [], errors: ["The file is empty."] };
  const header = nonEmpty[0].cells.map(cell => cell.trim().toLowerCase());
  const at = (...names: string[]) => { for (const name of names) { const index = header.indexOf(name); if (index >= 0) return index; } return -1; };
  const titleAt = at("title", "name");
  if (titleAt < 0) return { rows: [], errors: ["The first row needs a title column."] };
  const rows: ReviewCsvRow[] = [];
  for (const record of nonEmpty.slice(1)) {
    const cells = record.cells;
    const line = record.line;
    const textAt = (...names: string[]) => { const index = at(...names); return index >= 0 ? (cells[index] || "").trim() : ""; };
    const title = collapseStyle(cells[titleAt] || "");
    if (!title) { errors.push(`Row ${line} has no title.`); continue; }
    if (rows.length >= REVIEW_CSV_MAX_ROWS) { errors.push(`Only the first ${REVIEW_CSV_MAX_ROWS} reviews are read at once; import the rest separately.`); break; }
    const problems: string[] = [];
    const num = (label: string, min: number, max: number, ...names: string[]) => {
      const raw = textAt(...names).replace(/[$,%\s]/g, "");
      if (!raw) return null;
      const value = Number(raw);
      if (!Number.isFinite(value) || value < min || value > max) { problems.push(`${label} "${textAt(...names)}"`); return null; }
      return value;
    };
    const score = num("score", 50, 100, "score", "rating", "points");
    const abv = num("ABV", 1, 95, "abv", "abv %", "strength") ?? abvFromTitle(title);
    const price = num("price", 0, 1_000_000, "price");
    if (problems.length) { errors.push(`Row ${line} (${title}): check the ${problems.join(" and ")}.`); continue; }
    rows.push({
      title, abv, price, score, style: collapseStyle(textAt("style", "category")),
      taster: textAt("taster", "reviewer"), note: textAt("note", "tasting note", "notes"),
      producer: textAt("producer", "brand", "distillery"), line,
    });
  }
  return { rows, errors };
}

/** RFC 4180 records with the spreadsheet row number each starts on. */
function csvRecords(text: string): { cells: string[]; line: number }[] {
  const records: { cells: string[]; line: number }[] = [];
  let cells: string[] = [], current = "", quoted = false, line = 1, start = 1;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { current += '"'; i++; }
      else if (char === '"') quoted = false;
      else { if (char === "\n") line++; current += char; }
    } else if (char === '"') quoted = true;
    else if (char === ",") { cells.push(current); current = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      cells.push(current); records.push({ cells, line: start });
      cells = []; current = ""; line++; start = line;
    } else current += char;
  }
  if (current || cells.length) { cells.push(current); records.push({ cells, line: start }); }
  return records;
}

/** A Buying Guide page reduced to reviews. Used by the print worker and the spreadsheet preview. */
export function reviewsFromText(text: string): ReviewCsvRow[] {
  const rows: ReviewCsvRow[] = [];
  const pattern = /^(.{8,160}?),\s*(\d{2}(?:\.\d+)?)\s*%[\s\S]{0,400}?(\d{2})\s*(?:points)?/gm;
  for (const match of text.matchAll(pattern)) {
    const title = collapseStyle(match[1]);
    const score = Number(match[3]);
    if (score < 50 || score > 100) continue;
    rows.push({ title: `${title}, ${match[2]}%`, abv: Number(match[2]), price: null, score, style: "", taster: "", note: "", producer: "", line: rows.length + 1 });
  }
  return rows;
}

/**
 * One spreadsheet cell. Text that a spreadsheet would run as a formula (=, +, -, @ first) gets a leading apostrophe;
 * numbers stay numbers.
 */
export function csvEscape(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
