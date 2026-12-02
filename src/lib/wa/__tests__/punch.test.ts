import { describe, expect, it } from "vitest";
import { abvFromTitle, canonicalStyle, isAgaveStyle, mergeLiveRatings, parseIssueName, parseReviewCsv, ratingArchiveRow, reviewsFromText } from "../punch";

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
  });

  it("builds a finder row and merges a newer copy of the same bottle", () => {
    const row = ratingArchiveRow({ slug: "ardbeg-10", title: "Ardbeg 10 year old, 46%", score: 94, issue: "Fall 2026", published: "2026-10-19T16:00:00Z" });
    expect(row).toMatchObject({ c: "", s: 94, a: 46, issue: "Fall 2026", d: "2026-10-19" });
    const merged = mergeLiveRatings([{ slug: "ardbeg-10", s: 90 }, { slug: "oban-14", s: 88 }], [{ slug: "Ardbeg-10", s: 94 }]);
    expect(merged.map(item => item.s)).toEqual([94, 88]);
  });

  it("reads a review spreadsheet and names the rows it cannot use", () => {
    const parsed = parseReviewCsv("title,abv,score,style,note\nArdbeg 10,46,94,Single Malt Scotch,Peat\n,50,90,Rye,Missing\n");
    expect(parsed.rows[0]).toMatchObject({ title: "Ardbeg 10", abv: 46, score: 94, style: "Single Malt Scotch" });
    expect(parsed.errors[0]).toMatch(/Row 3/);
  });

  it("finds a review in Buying Guide text", () => {
    const found = reviewsFromText("Ardbeg 10 year old, 46%. Smoke and lemon. 94 points.");
    expect(found[0]).toMatchObject({ abv: 46, score: 94 });
  });
});
