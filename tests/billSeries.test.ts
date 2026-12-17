import { describe, expect, it } from "vitest";
import { documentNumber } from "../functions/src/core/documents";
import { salesSplit } from "../src/lib/analytics";

const profile = { prefix: "INV" } as never;
describe("GST/NG bill series", () => {
  it("starts at 1, separate prefixes, no overlap past 1000/10000", () => {
    expect(documentNumber(profile, "GST invoice", 1)).toBe("GST-0001");
    expect(documentNumber(profile, "Non-GST bill", 1)).toBe("NG-0001");
    expect(documentNumber(profile, "GST invoice", 10000)).toBe("GST-10000");
    expect(documentNumber(profile, "Non-GST bill", 10000)).toBe("NG-10000");
    expect(documentNumber(profile, "Estimate", 1001)).toBe("INV/E-01001");
    expect(documentNumber(profile, "Advance receipt", 1001)).toBe("INV/A-01001");
  });
  it("summary splits GST and Non-GST count + amount", () => {
    const now = new Date().toISOString();
    const data = { invoices: [
      { type: "GST invoice", issuedAt: now, totalPaise: 10000 },
      { type: "GST invoice", issuedAt: now, totalPaise: 5000 },
      { type: "Non-GST bill", issuedAt: now, totalPaise: 7000 },
      { type: "Estimate", issuedAt: now, totalPaise: 99900 },
    ] } as never;
    expect(salesSplit(data, 1)).toEqual({
      gst: { count: 2, amount: 15000 },
      nonGst: { count: 1, amount: 7000 },
    });
  });
});
