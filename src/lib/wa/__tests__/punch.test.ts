import { describe, expect, it } from "vitest";
import { abvFromTitle, BOTTLE_PHOTO_BASE, csvEscape, canonicalStyle, isAgaveStyle, mergeLiveRatings, parseIssueName, parseReviewCsv, ratingArchiveRow, ratingImage, reviewsFromText } from "../punch";

describe("review fields", () => {
  it("reads ABV from a title and from proof", () => {
    expect(abvFromTitle("Ardbeg 10 year old, 46%")).toBe(46);
    expect(abvFromTitle("A barrel proof rye, 114 proof")).toBe(57);
    expect(abvFromTitle("No strength given")).toBeNull();
  });

  it("collapses a double space and leaves a real rename for an admin", () => {
    expect(canonicalStyle("Blended  Scotch Whisky")).toBe("Blended Scotch Whisky");
    expect(canonicalStyle("American Malt")).toBe("American Malt");
  });

  it("knows tequila and mezcal from whisky", () => {
    expect(isAgaveStyle("Tequila Reposado")).toBe(true);
    expect(isAgaveStyle("Mezcal")).toBe(true);
    expect(isAgaveStyle("Single Malt Scotch")).toBe(false);
  });

  it("sorts a print issue by year and season", () => {
    expect(parseIssueName("Fall 2026")).toMatchObject({ season: "Fall", year: 2026 });
    expect(parseIssueName("Winter 2027").sort).toBeGreaterThan(parseIssueName("Fall 2026").sort);
    // The Winter issue is the December issue: it follows that year's Fall issue.
    expect(parseIssueName("Winter 2026").sort).toBeGreaterThan(parseIssueName("Fall 2026").sort);
    expect(parseIssueName("Spring 2026").sort).toBeLessThan(parseIssueName("Summer 2026").sort);
  });

  it("builds a finder row and merges a newer copy of the same bottle", () => {
    const row = ratingArchiveRow({ slug: "ardbeg-10", title: "Ardbeg 10 year old, 46%", score: 94, issue: "Fall 2026", published: "2026-10-19T16:00:00Z" });
    expect(row).toMatchObject({ c: "", s: 94, a: 46, issue: "Fall 2026", d: "2026-10-19" });
    const merged = mergeLiveRatings([{ slug: "ardbeg-10", s: 90 }, { slug: "oban-14", s: 88 }], [{ slug: "Ardbeg-10", s: 94 }]);
    expect(merged.map(item => item.s)).toEqual([94, 88]);
  });

  it("gives a rating its bottle photo from the CMS record, or none", () => {
    expect(ratingImage("Oban-14-43", {})).toBe("");
    expect(ratingImage("Oban-14-43", { legacy_media: { thumb_file: "" } })).toBe("");
    expect(ratingImage("Oban-14-43", { legacy_media: { thumb_file: "/files/galleries/oban.png" } })).toBe(`${BOTTLE_PHOTO_BASE}Oban-14-43`);
    const stored = ratingImage("Oban-14-43", { bottle_shot: { key: "public/bottles/wa/Oban-14-43.webp", at: "2026-12-03T10:00:00Z" }, legacy_media: { thumb_file: "" } });
    expect(stored).toBe(`${BOTTLE_PHOTO_BASE}Oban-14-43?v=${Date.parse("2026-12-03T10:00:00Z").toString(36)}`);
    expect(ratingImage("Oban-14-43", { bottle_shot: { removed: true }, legacy_media: { thumb_file: "/files/galleries/oban.png" } })).toBe("");
    expect(ratingArchiveRow({ slug: "Oban-14-43", title: "Oban 14", image: stored }).img).toBe(stored);
    expect(ratingArchiveRow({ slug: "Oban-14-43", title: "Oban 14" }).img).toBe("");
  });

  it("reads a review spreadsheet and names the rows it cannot use", () => {
    const parsed = parseReviewCsv("title,abv,score,style,note\nArdbeg 10,46,94,Single Malt Scotch,Peat\n,50,90,Rye,Missing\n");
    expect(parsed.rows[0]).toMatchObject({ title: "Ardbeg 10", abv: 46, score: 94, style: "Single Malt Scotch" });
    expect(parsed.errors[0]).toMatch(/Row 3/);
  });

  it("keeps a quoted tasting note with a line break as one review, and an empty cell as not given", () => {
    const parsed = parseReviewCsv('title,abv,score,price,note\r\n"Ardbeg 10 year old, 46%",,,,"Peat smoke,\nthen lemon"\r\nOban 14,43,,$95,Honey\r\n');
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ title: "Ardbeg 10 year old, 46%", abv: 46, score: null, price: null, note: "Peat smoke,\nthen lemon", line: 2 });
    expect(parsed.rows[1]).toMatchObject({ title: "Oban 14", abv: 43, score: null, price: 95, line: 4 });
  });

  it("names rows whose numbers cannot be right instead of importing them", () => {
    const parsed = parseReviewCsv("title,score,abv\nGood,91,46\nBad score,910,46\nBad abv,90,strong\n");
    expect(parsed.rows.map(row => row.title)).toEqual(["Good"]);
    expect(parsed.errors).toEqual(['Row 3 (Bad score): check the score "910".', 'Row 4 (Bad abv): check the ABV "strong".']);
  });

  it("keeps spreadsheet formulas from running in an export", () => {
    expect(csvEscape("=HYPERLINK(\"http://x\")")).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvEscape("-5")).toBe("-5");
    expect(csvEscape(-5)).toBe("-5");
    expect(csvEscape("Ardbeg, 10")).toBe('"Ardbeg, 10"');
  });

  it("finds a review in Buying Guide text", () => {
    const found = reviewsFromText("Ardbeg 10 year old, 46%. Smoke and lemon. 94 points.");
    expect(found[0]).toMatchObject({ abv: 46, score: 94 });
  });
});
