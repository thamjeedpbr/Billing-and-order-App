"use client";
import Decimal from "decimal.js";
import { Button } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal } from "@/components/payments/CollectPaymentModal";
import { SimplePaySheet } from "./simple/SimplePaySheet";
import { Sheet } from "./Sheet";
import { D, type Catalog, type Pay, type Pending } from "./types";

export function SettleOrderSheet({
  order,
  sym,
  methods,
  accounts,
  canCredit,
  busy,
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
  onClose: () => void;
  onConfirm: (payments: Pay[], meta?: { wallet: number }) => void;
  onRequestCustomer?: () => void;
}) {
  const PaySheet = simple ? SimplePaySheet : CollectPaymentModal;
  const balance = Decimal.max(D(order.grandTotal).minus(D(order.paidTotal)), 0);
  const isWalkIn = !order.customer || order.customer.toLowerCase().includes("walk-in") || !order.contactId;

  if (balance.lte(0.005)) {
    return (
      <Sheet title={`Collect & Bill — Token #${order.tokenNo ?? order.id}`} onClose={onClose} width="w-[520px]">
        <div className="mb-3 rounded-md bg-zebra p-3 text-[13px]">
          <div className="flex justify-between font-semibold">
            <span>Customer: {order.customer ?? "Walk-in"}</span>
            <span className="font-mono">Token #{order.tokenNo ?? order.id}</span>
          </div>
          <div className="mt-2 flex justify-between text-ink-soft">
            <span>Order total:</span>
            <span className="tabular-nums font-semibold text-ink">{fmt(order.grandTotal, sym)}</span>
          </div>
          {Number(order.paidTotal) > 0 && (
            <div className="flex justify-between text-green-700">
              <span>Advance already paid:</span>
              <span className="tabular-nums">−{fmt(order.paidTotal, sym)}</span>
            </div>
          )}
        </div>
        <div className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-[13px] text-green-800">
          ✓ Order is already fully prepaid. Click <b>Finalize bill</b> to print the receipt and mark it billed.
        </div>
        <div className="grid grid-cols-5 gap-2">
          <Button variant="secondary" className={`col-span-2 ${simple ? "!h-16 !text-[18px]" : "!h-11"}`} onClick={onClose}>Cancel</Button>
          <Button variant="money" className={`col-span-3 font-bold ${simple ? "!h-16 !text-[20px]" : "!h-11"}`} disabled={busy} onClick={() => onConfirm([])}>
            {busy ? "Finalizing…" : deliver ? "Complete & deliver" : "Finalize bill & print"}
          </Button>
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
      title={`${deliver ? "Pay & complete" : "Collect balance"} — Token #${order.tokenNo ?? order.id}`}
      confirmLabel={deliver ? "Pay & deliver" : undefined}
      subtitle={`Order Total: ${fmt(order.grandTotal, sym)}${Number(order.paidTotal) > 0 ? ` · Advance paid: ${fmt(order.paidTotal, sym)}` : ""} · Customer: ${order.customer ?? "Walk-in"}`}
      onClose={onClose}
      onRequestCustomer={onRequestCustomer}
      onConfirm={onConfirm}
      wallet
    />
  );
}

