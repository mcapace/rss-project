import { describe, expect, it } from "vitest";
import { auditRatings, replaceStyle, replaceTag, triageGroups } from "../finish";

describe("tag and style rewrites", () => {
  it("renames a tag and drops the duplicate it would create", () => {
    expect(replaceTag(["Proper Twelve", "Irish"], "Proper Twelve", "Proper No. Twelve")).toEqual(["Proper No. Twelve", "Irish"]);
    expect(replaceTag(["Bourbon", "Bourbon"], "Bourbon", "Bourbon")).toBeNull();
  });

  it("changes only the style that was named", () => {
    expect(replaceStyle("American Malt", "American Malt", "American Malt Whiskey")).toBe("American Malt Whiskey");
    expect(replaceStyle("Rye Whiskey", "American Malt", "American Malt Whiskey")).toBeNull();
  });

  it("groups a review gate by kind and reason", () => {
    expect(triageGroups([{ kind: "rating", reason: "extracted from print" }, { kind: "rating", reason: "extracted from print" }, { kind: "article", reason: "" }])).toEqual([
      { label: "rating · extracted from print", count: 2 },
      { label: "article · no reason recorded", count: 1 },
    ]);
  });

  it("names reviews the public file and the CMS do not share", () => {
    const report = auditRatings(
      [{ slug: "ardbeg-10", title: "Ardbeg 10", producer: "Ardbeg" }, { slug: "gone", title: "Gone", producer: "Ardbeg" }],
      [{ slug: "ardbeg-10", title: "Ardbeg 10", state: "published", producer: "Ardbeg" }, { slug: "map-test", title: "Map Test - DO NOT DELETE", state: "unpublished", producer: "Test" }],
    );
    expect(report.missingFromCms).toEqual(["Gone"]);
    expect(report.tests[0].title).toMatch(/Map Test/);
    expect(report.unpublished).toBe(1);
  });
});
