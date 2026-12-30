import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  makeProfile,
  profileSchema,
  productSchema,
} from "../functions/src/core/model";

describe("Non-GST on/off switch", () => {
  it("purana profile bina showNonGstBill ke parse hota hai (default OFF, Non-GST gayab)", () => {
    const p = makeProfile("Shop", "Owner", "") as Record<string, unknown>;
    delete p.showNonGstBill;
    const parsed = profileSchema.parse(p);
    expect(parsed.showNonGstBill).toBeUndefined();
    // Billing screen: sirf === true par Non-GST button, warna gayab
    const billing = readFileSync("src/pages/Billing.tsx", "utf8");
    expect(billing).toContain("{data.profile.showNonGstBill === true && (");
  });
  it("switch band save hota hai aur Settings me hai", () => {
    const p = profileSchema.parse({
      ...makeProfile("Shop", "Owner", ""),
      showNonGstBill: false,
    });
    expect(p.showNonGstBill).toBe(false);
    const mgmt = readFileSync("src/pages/Management.tsx", "utf8");
    expect(mgmt).toContain("Non-GST bill wala button dikhao");
    expect(mgmt).toContain('set("showNonGstBill", e.target.checked)');
  });
  it("switch band + gstRegistered OFF: Non-GST hamesha gayab, GST hi khulega", () => {
    // 1.0.73 ki galti: gstRegistered OFF dukaan par switch band karne
    // par bhi Non-GST dikhta tha aur GST grey tha.
    const p = profileSchema.parse({
      ...makeProfile("Shop", "Owner", ""),
      showNonGstBill: false,
      gstRegistered: false,
    });
    expect(p.showNonGstBill).toBe(false);
    expect(p.gstRegistered).toBe(false);
    const billing = readFileSync("src/pages/Billing.tsx", "utf8");
    // Non-GST button sirf switch par nirbhar, gstRegistered par nahi
    expect(billing).toContain("{data.profile.showNonGstBill === true && (");
    expect(billing).not.toContain("!data.profile.gstRegistered) && (");
    // Naya bill aur estimate-convert seedha GST, bina gstRegistered shart
    expect(billing).toContain("data.profile.showNonGstBill !== true");
    // Switch band karte hi Settings me gstRegistered auto ON + GSTIN box
    const mgmt = readFileSync("src/pages/Management.tsx", "utf8");
    expect(mgmt).toContain('if (!e.target.checked) set("gstRegistered", true)');
    expect(mgmt).toContain("GSTIN (GST bill ke liye jaruri)");
  });
  it("naya profile default OFF rakhta hai (sirf GST)", () => {
    expect(makeProfile("Shop", "Owner", "").showNonGstBill).toBe(false);
  });
});

describe("Add product form simplify", () => {
  it("upar sirf 6 cheez, baaki aur detail ke peeche", () => {
    const catalog = readFileSync("src/pages/Catalog.tsx", "utf8");
    const form = catalog.slice(
      catalog.indexOf("function ProductForm"),
      catalog.indexOf("function ProductDetail"),
    );
    const detailAt = form.indexOf("Aur detail (optional)");
    expect(detailAt).toBeGreaterThan(0);
    const top = form.slice(0, detailAt);
    for (const label of [
      "Cheez ka naam (Product name)",
      "Type (Category)",
      "Dhaatu (Metal)",
      "Shuddhta (Purity)",
      "Ek piece ka wazan (gram)",
      "Kitne piece hain",
    ])
      expect(top).toContain(label);
    for (const hidden of [
      "SKU / barcode",
      "HUID",
      "Patthar ka wazan",
      "Aur katauti",
      "Kharid daam",
      "Banwai / making",
      "Making ka hisaab",
      "HSN code",
    ]) {
      expect(top).not.toContain(hidden);
      expect(form.slice(detailAt)).toContain(hidden);
    }
  });
  it("sirf 6 cheez bharne par product save hota hai", () => {
    const p = productSchema.parse({
      id: "x1",
      name: "Sone ki angoothi",
      sku: "SKU-TEST1", // form khali SKU khud bana deta hai
      category: "Rings",
      metal: "Gold",
      purity: "22K",
      gross: 3.5,
      stone: 0,
      deduction: 0,
      stock: 2,
      cost: 0,
      makingMode: "Fixed",
      making: 0,
      hsn: "",
      huid: "",
    });
    expect(p.name).toBe("Sone ki angoothi");
    expect(p.stock).toBe(2);
    const catalog = readFileSync("src/pages/Catalog.tsx", "utf8");
    expect(catalog).toContain("if (!v.sku.trim())");
  });
});
