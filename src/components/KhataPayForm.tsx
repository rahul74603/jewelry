import { useState } from "react";
import { tenderModes, type TenderMode } from "../../functions/src/core/model";
import { useShop, useToast } from "../lib/store";
import { rupee, err, key } from "../lib/format";
import { Field, Problem, Select } from "./ui";

/**
 * Khata "Payment liya" — one-tap payment against a customer's udhar.
 * The amount is pre-filled with the full outstanding balance (the usual
 * case: the customer came to clear the kist), with a "Kuch amount" chip
 * for a part payment. The shopkeeper never picks a bill — the payment
 * allocates to the oldest unpaid bill first (see allocateKhataPayments).
 * One confirm records it; the bill itself never changes.
 */
export function KhataPayForm({
  customerId,
  customerName,
  duePaise,
  close,
}: {
  customerId: string;
  customerName: string;
  duePaise: number;
  close: () => void;
}) {
  const { perform } = useShop(),
    notify = useToast(),
    [error, E] = useState(""),
    [busy, B] = useState(false),
    [mode, MO] = useState<TenderMode>("Cash");
  const rupees = (paise: number) =>
    Number((paise / 100).toFixed(2)).toString();
  const [amount, A] = useState(rupees(duePaise));
  const amountPaise = Math.round(Number(amount) * 100);
  const over =
    Number.isFinite(Number(amount)) && amountPaise > duePaise
      ? amountPaise - duePaise
      : 0;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        E("");
        const rs = Number(amount);
        if (!Number.isFinite(rs) || rs <= 0)
          return E("Kitna paisa mila, wo likho.");
        if (Math.round(rs * 100) > duePaise)
          return E(
            `Amount bakaya ${rupee(duePaise, 2)} se zyada hai — zyada paisa ho to alag se Advance receipt banao.`,
          );
        try {
          B(true);
          await perform("khataPayment", {
            payment: {
              id: `khatapay-${key()}`,
              customerId,
              at: new Date().toISOString(),
              amountPaise: Math.round(rs * 100),
              mode,
              note: "",
            },
          });
          notify("Payment jama ho gaya.");
          close();
        } catch (e2) {
          E(err(e2));
        } finally {
          B(false);
        }
      }}
    >
      <div className="form-grid">
        <Field
          label="Kitna paisa mila (₹)"
          full
          hint={`${customerName} ka bakaya ${rupee(duePaise, 2)} hai — poora mila ho to kuch badalna nahi, bas neeche dabao.`}
        >
          <input
            type="number"
            min="0"
            step="0.01"
            value={amount}
            onChange={(e) => A(e.target.value)}
            placeholder={`Bakaya ${rupee(duePaise, 2)}`}
          />
        </Field>
        <div className="field full">
          <span>Quick amount</span>
          <span className="seg-row">
            <button
              type="button"
              className="btn outline"
              onClick={() => A(rupees(duePaise))}
            >
              Poora bakaya {rupee(duePaise, 2)}
            </button>
            <button
              type="button"
              className="btn outline"
              onClick={() => A("")}
            >
              Kuch amount
            </button>
          </span>
        </div>
        <Field label="Mode">
          <Select
            value={mode}
            onChange={(e) => MO(e.target.value as TenderMode)}
          >
            {tenderModes.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </Select>
        </Field>
      </div>
      {over > 0 && (
        <p className="muted">
          Ye amount bakaya se {rupee(over, 2)} zyada hai — itna zyada nahi le
          sakte, zyada ho to Advance receipt banao.
        </p>
      )}
      <Problem message={error} />
      <div className="modal-actions">
        <button disabled={busy} className="btn primary">
          {busy ? "Saving…" : "Payment jama karo"}
        </button>
      </div>
    </form>
  );
}
