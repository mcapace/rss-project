import { describe, expect, it } from "vitest";
import { zeroOhVariant } from "../library-search";

describe("zeroOhVariant", () => {
  it("swaps zero and the letter O in a word that mixes digits and letters", () => {
    expect(zeroOhVariant("2X0")).toBe("2Xo");
    expect(zeroOhVariant("2xo bottle")).toBe("2x0 bottle");
  });
  it("leaves plain words and plain numbers alone", () => {
    expect(zeroOhVariant("bourbon bottle")).toBeNull();
    expect(zeroOhVariant("Macallan 1972")).toBeNull();
    expect(zeroOhVariant("100 proof")).toBeNull();
  });
});
