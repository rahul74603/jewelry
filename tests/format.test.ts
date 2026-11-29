import { describe, it, expect } from "vitest";
import { levyRate, rateText } from "../src/lib/format";

describe("GST levy rates printed on the bill", () => {
  it("splits the bill GST % into two halves for CGST/SGST/UTGST", () => {
    expect(levyRate("CGST", 3)).toBe(1.5);
    expect(levyRate("SGST", 3)).toBe(1.5);
    expect(levyRate("CGST", 5)).toBe(2.5);
    expect(levyRate("UTGST", 5)).toBe(2.5);
    expect(levyRate("SGST", 18)).toBe(9);
  });

  it("keeps the whole % for IGST", () => {
    expect(levyRate("IGST", 3)).toBe(3);
    expect(levyRate("IGST", 18)).toBe(18);
  });

  it("prints rates without trailing zeros", () => {
    expect(rateText(1.5)).toBe("1.5");
    expect(rateText(2.5)).toBe("2.5");
    expect(rateText(1.25)).toBe("1.25");
    expect(rateText(3)).toBe("3");
  });
});
