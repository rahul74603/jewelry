import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { gramsToTola, tolaToGrams, formatTola } from "../src/lib/tola";

describe("Tola hisaab (10 gram = 1 tola)", () => {
  it("conversion sahi hai", () => {
    expect(gramsToTola(10)).toBe(1);
    expect(gramsToTola(15)).toBe(1.5);
    expect(gramsToTola(5)).toBe(0.5);
    expect(tolaToGrams(1.5)).toBe(15);
    expect(tolaToGrams(gramsToTola(23.4))).toBeCloseTo(23.4);
  });
  it("dikhane wala text", () => {
    expect(formatTola(15)).toBe("(1.5 tola)");
    expect(formatTola(10)).toBe("(1 tola)");
    expect(formatTola(2.5)).toBe("(0.25 tola)");
    expect(formatTola(0)).toBe("");
    expect(formatTola(NaN)).toBe("");
  });
  it("stock form aur billing vazan ke paas tola dikhta hai", () => {
    const catalog = readFileSync("src/pages/Catalog.tsx", "utf8");
    const billing = readFileSync("src/pages/Billing.tsx", "utf8");
    expect(catalog).toContain("formatTola(Number(grossVal))");
    expect(billing).toContain("formatTola(Number(qaWeight))");
  });
});
