import { describe, it, expect } from "vitest";
import { demoMutation, seedDemo } from "../src/lib/demo";
import { buildQuickProduct, rateUpsertFor } from "../src/lib/billFlow";
import {
  allocateKhataPayments,
  billRemainingPaise,
  calculateInvoice,
  customerDuePaise,
  livePaymentStatus,
} from "../functions/src/core/billing";
import { key } from "../src/lib/format";
import {
  emptyWorkspace,
  makeProfile,
  type InvoiceInput,
  type Workspace,
} from "../functions/src/core/model";

const now = () => new Date().toISOString();
const fresh = (): Workspace =>
  emptyWorkspace(makeProfile("Test shop", "Owner", ""));

/** One quick piece on the shelf (Gold 22K, 5 g at ₹500/g + Fixed making
 * ₹100 = ₹2,600 bill) plus a named customer. */
function stocked(): Workspace {
  let w = fresh();
  const product = buildQuickProduct({
    category: "Rings",
    type: "Band",
    metal: "Gold",
    purity: "22K",
    rate: 500,
    weight: 5,
    lagat: 0,
    making: 100,
  });
  w = demoMutation(w, "product", product);
  // Quick product ships with stock 1; two bills need two pieces.
  w = demoMutation(w, "adjust", {
    id: key(),
    productId: product.id,
    delta: 5,
    reason: "test stock",
  });
  const rate = rateUpsertFor(w.rates, "Gold", "22K", 500, "2026-01-01T00:00:00.000Z");
  w = demoMutation(w, "rate", rate!);
  w = demoMutation(w, "customer", {
    id: "c-priya",
    name: "Priya",
    phone: "9876543210",
    email: "",
    address: "",
    gstin: "",
  });
  return w;
}

function finalize(w: Workspace, input: InvoiceInput): Workspace {
  const preview = calculateInvoice(w, input, now(), "PREVIEW");
  return demoMutation(w, "invoice", {
    ...input,
    confirmation: {
      totalPaise: preview.totalPaise,
      balancePaise: preview.balancePaise,
    },
  });
}

/** A ₹2,600 Non-GST bill with ₹1,000 paid at the counter (₹1,600 udhar). */
function partialBill(w: Workspace): { w: Workspace; billId: string } {
  const product = w.products[0];
  const next = finalize(w, {
    id: key(),
    customerId: "c-priya",
    type: "Non-GST bill",
    items: [
      {
        productId: product.id,
        quantity: 1,
        makingMode: product.makingMode,
        making: product.making,
        wastagePct: 0,
        stoneValue: 0,
        otherCharges: 0,
        discount: 0,
      },
    ],
    paid: 1000,
    settlement: "part",
    mode: "Cash",
  } as InvoiceInput);
  const bill = next.invoices[next.invoices.length - 1];
  expect(bill.totalPaise).toBe(260000);
  expect(bill.balancePaise).toBe(160000);
  return { w: next, billId: bill.id };
}

function pay(
  w: Workspace,
  customerId: string,
  amountPaise: number,
  mode: "Cash" | "UPI" | "Bank" | "Card" | "Other" = "Cash",
): Workspace {
  return demoMutation(w, "khataPayment", {
    payment: {
      id: key(),
      customerId,
      at: now(),
      amountPaise,
      mode,
      note: "",
    },
  });
}

describe("khata payment — udhar ki kist", () => {
  it("reduces the customer due and the bill remaining", () => {
    let { w, billId } = partialBill(stocked());
    expect(customerDuePaise(w, "c-priya")).toBe(160000);
    w = pay(w, "c-priya", 60000);
    expect(customerDuePaise(w, "c-priya")).toBe(100000);
    expect(billRemainingPaise(w, w.invoices.find((b) => b.id === billId)!)).toBe(100000);
    expect(livePaymentStatus(w, w.invoices.find((b) => b.id === billId)!)).toBe("Partial");
  });

  it("marks the bill Paid when the last kist clears it — no second bill", () => {
    let { w, billId } = partialBill(stocked());
    const before = w.invoices.length;
    w = pay(w, "c-priya", 160000);
    expect(w.invoices.length).toBe(before); // no new bill record
    const bill = w.invoices.find((b) => b.id === billId)!;
    expect(billRemainingPaise(w, bill)).toBe(0);
    expect(livePaymentStatus(w, bill)).toBe("Paid");
    expect(customerDuePaise(w, "c-priya")).toBe(0);
  });

  it("allocates oldest bill first (FIFO) across two bills", () => {
    let { w } = partialBill(stocked());
    ({ w } = partialBill(w));
    expect(customerDuePaise(w, "c-priya")).toBe(320000);
    w = pay(w, "c-priya", 200000); // clears bill 1 (160000) + 40000 of bill 2
    const [b1, b2] = w.invoices;
    expect(billRemainingPaise(w, b1)).toBe(0);
    expect(billRemainingPaise(w, b2)).toBe(120000);
    expect(allocateKhataPayments(w, "c-priya").get(b1.id)).toBe(160000);
    expect(allocateKhataPayments(w, "c-priya").get(b2.id)).toBe(40000);
  });

  it("rejects overpayment, payment with no due, and unknown customer", () => {
    let { w } = partialBill(stocked());
    expect(() => pay(w, "c-priya", 160001)).toThrow(/zyada hai/);
    expect(() => pay(w, "c-nobody", 100)).toThrow(/Customer nahi mila/);
    w = pay(w, "c-priya", 160000);
    expect(() => pay(w, "c-priya", 100)).toThrow(/koi bakaya nahi/);
  });

  it("rejects a duplicate payment id", () => {
    const { w } = partialBill(stocked());
    const payment = {
      id: key(),
      customerId: "c-priya",
      at: now(),
      amountPaise: 50000,
      mode: "Cash" as const,
      note: "",
    };
    const once = demoMutation(w, "khataPayment", { payment });
    expect(() => demoMutation(once, "khataPayment", { payment })).toThrow(
      /pehle se jama/,
    );
  });

  it("skips a voided bill — its payments shift to the next bill", () => {
    let { w } = partialBill(stocked());
    const first = w.invoices[0];
    ({ w } = partialBill(w));
    w = pay(w, "c-priya", 160000); // would clear bill 1
    w = demoMutation(w, "void", { id: first.id });
    // Bill 1 is void: the ₹1,600 now covers bill 2 instead.
    expect(billRemainingPaise(w, w.invoices[1])).toBe(0);
    expect(customerDuePaise(w, "c-priya")).toBe(0);
  });

  it("an advance receipt reduces the due like account credit", () => {
    let { w } = partialBill(stocked());
    w = finalize(w, {
      id: key(),
      customerId: "c-priya",
      type: "Advance receipt",
      items: [],
      paid: 500,
      settlement: "full",
      mode: "Cash",
      advanceFor: "Order",
    } as InvoiceInput);
    expect(customerDuePaise(w, "c-priya")).toBe(110000);
  });

  it("old workspaces without khataPayments still validate (default [])", () => {
    const w = seedDemo();
    expect(Array.isArray(w.khataPayments)).toBe(true);
  });
});
