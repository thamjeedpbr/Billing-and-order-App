"use client";
import Decimal from "decimal.js";
import { Button } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal } from "@/components/payments/CollectPaymentModal";
import { SimplePaySheet } from "./simple/SimplePaySheet";
import { Sheet } from "./Sheet";
import { useReceiptPrint } from "./receipt-print";
import { D, type Catalog, type Pay, type Pending } from "./types";

export function SettleOrderSheet({
  order,
  sym,
  methods,
  accounts,
  canCredit,
  busy,
  error = null,
  onClose,
  onConfirm,
  onRequestCustomer,
  deliver = false,
  simple = false,
}: {
  deliver?: boolean;
  /** Simple POS: big-type pay sheet and buttons (docs/22). */
  simple?: boolean;
  order: Pending[number];
  sym: string;
  methods: Catalog["methods"];
  accounts: Catalog["accounts"];
  canCredit: boolean;
  busy: boolean;
  /** What went wrong with the last attempt, shown in the sheet. */
  error?: string | null;
  onClose: () => void;
  onConfirm: (payments: Pay[], meta?: { wallet: number; points?: number; noPrint?: boolean }) => void;
  onRequestCustomer?: () => void;
}) {
  const PaySheet = simple ? SimplePaySheet : CollectPaymentModal;
  const printsReceipt = useReceiptPrint();
  const balance = Decimal.max(D(order.grandTotal).minus(D(order.paidTotal)), 0);
  const isWalkIn = !order.customer || order.customer.toLowerCase().includes("walk-in") || !order.contactId;

  if (balance.lte(0.005)) {
    return (
      <Sheet title={`Bill — Token #${order.tokenNo ?? order.id}`} onClose={onClose} width="w-[520px]">
        <div className="mb-3 rounded-lg bg-zebra p-3 text-[14px]">
          <div className="flex justify-between font-semibold">
            <span>Customer: {order.customer ?? "Walk-in"}</span>
            <span className="tabular-nums">Token #{order.tokenNo ?? order.id}</span>
          </div>
          <div className="mt-2 flex justify-between text-ink-soft">
            <span>Order total:</span>
            <span className="tabular-nums font-semibold text-ink">{fmt(order.grandTotal, sym)}</span>
          </div>
          {Number(order.paidTotal) > 0 && (
            <div className="flex justify-between text-accent-2">
              <span>Advance already paid:</span>
              <span className="tabular-nums">−{fmt(order.paidTotal, sym)}</span>
            </div>
          )}
        </div>
        <div className="mb-4 rounded-lg border border-[#c9d9f8] bg-brand-soft p-3 text-[14px] text-accent-2">
          Already paid in full. {printsReceipt ? "Billing it prints the receipt." : "Bill it to finish the order."}
        </div>
        {error && !busy && <p role="alert" className="mb-3 rounded-lg border border-[#f3c6c6] bg-stop-soft px-3 py-2 text-[14px] font-medium text-stop">{error}</p>}
        <div className="grid grid-cols-5 gap-2">
          <Button variant="secondary" className={`col-span-2 ${simple ? "!h-16 !text-[18px]" : "!h-11"}`} onClick={onClose}>Cancel</Button>
          <Button variant="money" className={`col-span-3 font-bold ${simple ? "!h-16 !text-[20px]" : "!h-11"}`} disabled={busy} onClick={() => onConfirm([])}>
            {busy ? "Saving…" : deliver ? "Bill and hand over" : printsReceipt ? "Bill and print" : "Bill"}
          </Button>
          {printsReceipt && <Button variant="secondary" className={`col-span-5 font-bold ${simple ? "!h-14 !text-[18px]" : "!h-11"}`} disabled={busy} onClick={() => onConfirm([], { wallet: 0, noPrint: true })}>{deliver ? "Bill and hand over, no print" : "Bill, no print"}</Button>}
        </div>
      </Sheet>
    );
  }

  return (
    <PaySheet
      total={balance.toFixed(2)}
      sym={sym}
      methods={methods}
      accounts={accounts}
      customer={
        !isWalkIn
          ? {
              id: order.contactId ?? 0,
              name: order.customer!,
              mobile: order.mobile ?? "",
              code: null,
              isDefault: false,
              priceGroupId: null,
              customerGroupId: null,
              creditLimit: null,
              groupPriceGroupId: null,
              groupDiscount: null,
              due: "0",
            }
          : null
      }
      canCredit={canCredit}
      busy={busy}
      error={error}
      title={`${deliver ? "Pay and hand over" : "Collect the balance"} — Token #${order.tokenNo ?? order.id}`}
      confirmLabel={deliver ? "Pay and hand over" : undefined}
      subtitle={`Order total ${fmt(order.grandTotal, sym)}${Number(order.paidTotal) > 0 ? ` · advance paid ${fmt(order.paidTotal, sym)}` : ""} · ${order.customer ?? "Walk-in customer"}`}
      onClose={onClose}
      onRequestCustomer={onRequestCustomer}
      onConfirm={onConfirm}
      payOnly
      wallet
      points={{ billTotal: order.grandTotal }}
    />
  );
}

