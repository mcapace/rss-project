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

const SEASONS = ["Winter", "Spring", "Summer", "Fall"];

/** "Fall 2026" becomes a season, a year, and a sort key. */
export function parseIssueName(name: string): { season: string | null; year: number | null; sort: number } {
  const year = /(\d{4})/.exec(name);
  const season = SEASONS.find(item => name.toLowerCase().includes(item.toLowerCase())) ?? null;
  const y = year ? Number(year[1]) : null;
  const seasonAt = season ? SEASONS.indexOf(season) : 0;
  return { season, year: y, sort: (y ?? 0) * 10 + seasonAt };
}

export type ArchiveRating = {
  slug: string; n: string; c: string; s: number; p: number; a: number; pr: string; by: string;
  issue: string; d: string; sm: number; sw: number; ri: number; li: number; img: string; w: string;
};

export function ratingArchiveRow(input: {
  slug: string; title: string; category?: string; score?: number; price?: number; abv?: number;
  producer?: string; taster?: string; issue?: string; published?: string;
}): ArchiveRating {
  const day = (input.published || "").slice(0, 10);
  return {
    slug: input.slug, n: input.title, c: input.category || "", s: input.score ?? 0, p: input.price ?? 0,
    a: input.abv ?? abvFromTitle(input.title) ?? 0, pr: input.producer || "", by: input.taster || "",
    issue: input.issue || "", d: day, sm: 0, sw: 0, ri: 0, li: 0, img: "", w: "",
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

/** A Buying Guide spreadsheet: a header row, then one review per line. */
export function parseReviewCsv(text: string): { rows: ReviewCsvRow[]; errors: string[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim());
  const errors: string[] = [];
  if (!lines.length) return { rows: [], errors: ["The file is empty."] };
  const header = splitCsv(lines[0]).map(cell => cell.trim().toLowerCase());
  const at = (name: string) => header.indexOf(name);
  const titleAt = at("title") >= 0 ? at("title") : at("name");
  if (titleAt < 0) return { rows: [], errors: ["The first row needs a title column."] };
  const rows: ReviewCsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsv(lines[i]);
    const title = (cells[titleAt] || "").trim();
    if (!title) { errors.push(`Row ${i + 1} has no title.`); continue; }
    const num = (name: string) => { const n = at(name); const raw = n >= 0 ? cells[n] : ""; const value = Number(String(raw).replace(/[$,]/g, "")); return Number.isFinite(value) ? value : null; };
    const textAt = (name: string) => { const n = at(name); return n >= 0 ? (cells[n] || "").trim() : ""; };
    const abv = num("abv") ?? abvFromTitle(title);
    rows.push({
      title, abv, price: num("price"), score: num("score"), style: collapseStyle(textAt("style") || textAt("category")),
      taster: textAt("taster") || textAt("reviewer"), note: textAt("note") || textAt("tasting note"),
      producer: textAt("producer") || textAt("brand"), line: i + 1,
    });
  }
  return { rows, errors };
}

function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let current = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') { if (quoted && line[i + 1] === '"') { current += '"'; i++; } else quoted = !quoted; }
    else if (char === "," && !quoted) { cells.push(current); current = ""; }
    else current += char;
  }
  cells.push(current);
  return cells;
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

export function csvEscape(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
