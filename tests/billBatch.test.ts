import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  calculateInvoice,
  customerDuePaise,
  billRemainingPaise,
} from "../functions/src/core/billing";
import {
  makeProfile,
  emptyWorkspace,
  invoiceSchema,
  profileSchema,
  workspaceSchema,
  type InvoiceInput,
  type Workspace,
} from "../functions/src/core/model";
import { pageRule, papers } from "../src/lib/paper";

const date = "2026-12-15T10:00:00.000Z";
function data(): Workspace {
  const d = emptyWorkspace({
    ...makeProfile("Pawan Jewellers", "Pawan", ""),
    gstin: "23ABCDE1234F1Z5",
    gstRegistered: true,
    format: "A5",
    taxes: [{ hsn: "7113", percent: 3, effective: "2026-01-01" }],
  });
  d.products = [
    {
      id: "a",
      name: "Gold ring 22K",
      category: "Rings",
      sku: "R-1",
      metal: "Gold",
      purity: "22K",
      stock: 5,
      gross: 5,
      stone: 0,
      deduction: 0,
      cost: 40000,
      makingMode: "Fixed",
      making: 1000,
      hsn: "7113",
      huid: "",
    },
  ];
  d.customers = [
    { id: "c", name: "Ramesh", email: "", address: "", phone: "", gstin: "" },
  ];
  d.rates = [
    {
      id: "r",
      metal: "Gold",
      purity: "22K",
      rate: 10000,
      effectiveAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  return d;
}
const input = (patch: Partial<InvoiceInput> = {}): InvoiceInput => ({
  id: "b1",
  customerId: "c",
  type: "Non-GST bill",
  items: [
    {
      productId: "a",
      quantity: 1,
      makingMode: "Fixed",
      making: 1000,
      wastagePct: 0,
      stoneValue: 0,
      otherCharges: 0,
      discount: 0,
    },
  ],
  paid: 0,
  billDiscount: 0,
  settlement: "part",
  mode: "Cash",
  ...patch,
});

describe("Bill-level discount / round off (after GST)", () => {
  it("Non-GST: discount comes off the final total, partial payment leaves correct udhar", () => {
    // 5g x 10000 + 1000 making = 51000; discount 1000 -> 50000 round figure.
    const b = calculateInvoice(
      data(),
      input({ billDiscount: 1000, paid: 20000 }),
      date,
      "INV-1",
    );
    expect(b.subtotalPaise).toBe(5100000);
    expect(b.taxPaise).toBe(0);
    expect(b.billDiscountPaise).toBe(100000);
    expect(b.totalPaise).toBe(5000000);
    expect(b.paidPaise).toBe(2000000);
    expect(b.balancePaise).toBe(3000000);
  });

  it("GST: tax is charged first, discount after — taxable value unchanged", () => {
    // Taxable 51000, GST 3% = 1530, total 52530; discount 530 -> 52000.
    const b = calculateInvoice(
      data(),
      input({
        type: "GST invoice",
        placeOfSupply: "23",
        gstPercent: 3,
        billDiscount: 530,
        paid: 52000,
        settlement: "full",
      }),
      date,
      "GST-1",
    );
    expect(b.subtotalPaise).toBe(5100000);
    expect(b.taxPaise).toBe(153000);
    expect(b.billDiscountPaise).toBe(53000);
    expect(b.totalPaise).toBe(5200000);
    expect(b.balancePaise).toBe(0);
    // CGST/SGST split still on the full taxable value.
    const comps = b.lines[0].components ?? {};
    expect((comps.CGST ?? 0) + (comps.SGST ?? 0)).toBe(153000);
  });

  it("rejects discount bigger than the bill total and discount on advance", () => {
    expect(() =>
      calculateInvoice(data(), input({ billDiscount: 51001 }), date, "x"),
    ).toThrow("Discount");
    expect(() =>
      calculateInvoice(
        data(),
        input({
          type: "Advance receipt",
          items: [],
          advanceFor: "Ring order",
          paid: 5000,
          billDiscount: 100,
        }),
        date,
        "x",
      ),
    ).toThrow("Advance");
  });

  it("khata due and bill remaining use the discounted total", () => {
    const d = data();
    const b = calculateInvoice(
      d,
      input({ billDiscount: 1000, paid: 20000 }),
      date,
      "INV-1",
    );
    d.invoices = [b];
    expect(customerDuePaise(d, "c")).toBe(3000000);
    d.khataPayments = [
      {
        id: "k1",
        customerId: "c",
        at: date,
        amountPaise: 3000000,
        mode: "Cash",
        note: "",
      },
    ];
    expect(billRemainingPaise(d, b)).toBe(0);
    expect(customerDuePaise(d, "c")).toBe(0);
  });

  it("old inputs without billDiscount parse as 0 (backup/sync compat)", () => {
    const { billDiscount: _drop, ...old } = input();
    const parsed = invoiceSchema.parse(old);
    expect(parsed.billDiscount).toBe(0);
    const b = calculateInvoice(data(), parsed, date, "INV-old");
    expect(b.billDiscountPaise).toBe(0);
    expect(b.totalPaise).toBe(5100000);
  });

  it("estimate with discount still makes no payment/stock movement", () => {
    const b = calculateInvoice(
      data(),
      input({ type: "Estimate", billDiscount: 1000 }),
      date,
      "E-1",
    );
    expect(b.totalPaise).toBe(5000000);
    expect(b.paidPaise).toBe(0);
  });
});

describe("Bill templates", () => {
  it("profile stores the chosen template; old profiles without it still parse", () => {
    const p = makeProfile("Shop", "Owner", "");
    expect(p.billTemplate).toBe("classic");
    const { billTemplate: _drop, ...old } = p;
    expect(profileSchema.parse(old).billTemplate).toBeUndefined();
    expect(
      profileSchema.parse({ ...p, billTemplate: "emerald" }).billTemplate,
    ).toBe("emerald");
    expect(() =>
      profileSchema.parse({ ...p, billTemplate: "neon" }),
    ).toThrow();
  });

  it("issued bill keeps the shop template snapshot", () => {
    const d = data();
    d.profile.billTemplate = "royal";
    const b = calculateInvoice(d, input(), date, "INV-1");
    expect(b.shop.billTemplate).toBe("royal");
    // Workspace with the bill validates (backup restore path).
    d.invoices = [b];
    expect(() => workspaceSchema.parse(d)).not.toThrow();
  });

  it("each template id renders a structurally different layout", () => {
    const css = readFileSync("src/components/invoice.css", "utf8");
    for (const layout of ["modern", "compact", "traditional", "premium", "elegant"])
      expect(css).toContain(`[data-layout="${layout}"]`);
    // Structural markers, not just colours:
    expect(css).toContain("grid-template-areas"); // premium sidebar
    expect(css).toContain("3px double"); // traditional frame
    expect(css).toContain("border-collapse: separate"); // elegant cards
    expect(css).toContain("nth-child(even)"); // compact stripes
    // A5 one-page budget kept for every layout.
    expect(css).toContain('[data-format="A5"][data-layout="premium"]');
    expect(css).toContain('[data-format="A5"][data-layout="elegant"]');
    // Bada logo border-touch; BIS badge gaya, licence text aaya
    expect(css).toContain('.brand-logo');
    expect(css).toContain('.bis-licence');
    expect(css).not.toContain('.bis-mark');
  });
});

describe("A5 one page", () => {
  it("page rule is exactly A5 with small margins", () => {
    expect(papers.A5).toEqual([148, 210, 6]);
    expect(pageRule("A5")).toContain("size: 148mm 210mm");
    expect(pageRule("A5")).toContain("margin: 6mm");
  });
});

describe("BIS licence number", () => {
  it("old profile bina bisLicence ke parse hota hai", () => {
    const p = makeProfile("Shop", "Owner", "") as Record<string, unknown>;
    delete p.bisLicence;
    expect(() => profileSchema.parse(p)).not.toThrow();
  });
  it("licence number profile me save hota hai, badge nahi chhapta", () => {
    const p = profileSchema.parse({
      ...makeProfile("Shop", "Owner", ""),
      bisLicence: "CM/L-1234567890",
    });
    expect(p.bisLicence).toBe("CM/L-1234567890");
    const receipt = readFileSync("src/components/InvoiceReceipt.tsx", "utf8");
    expect(receipt).toContain("BIS Licence No. {shop.bisLicence}");
    expect(receipt).toContain("{shop.bisLicence && (");
    expect(receipt).not.toContain("bis-mark");
    expect(receipt).not.toContain("HALLMARK");
    const mgmt = readFileSync("src/pages/Management.tsx", "utf8");
    expect(mgmt).toContain("BIS licence number (optional)");
  });
});
