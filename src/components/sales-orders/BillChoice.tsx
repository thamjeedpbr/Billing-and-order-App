"use client";
import { useState, type ReactNode } from "react";
import { Modal } from "@/components/ui/Modal";
import { fmt } from "@/components/documents/money";
import { fmtTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { todaysBillForOrder } from "@/lib/services/sales-orders";

type Bill = NonNullable<Awaited<ReturnType<typeof todaysBillForOrder>>>;
type Pick = { appendTo: number | null } | null; // null = cancelled

/**
 * Running bill: before an order is billed, if the customer already has a bill from today, ask whether to add this
 * order to it or start a new bill. `choose` resolves to { appendTo } (null = new bill) or null when cancelled.
 */
export function useBillChoice(sym: string): { choose: (orderId: number, contactId?: number | null) => Promise<Pick>; dialog: ReactNode } {
  const tz = useTimeZone();
  const [ask, setAsk] = useState<{ bill: Bill; done: (p: Pick) => void } | null>(null);
  const choose = async (orderId: number, contactId?: number | null): Promise<Pick> => {
    const bill = await todaysBillForOrder(orderId, contactId ?? null).catch(() => null);
    if (!bill) return { appendTo: null };
    return new Promise<Pick>((resolve) => setAsk({ bill, done: (p) => { setAsk(null); resolve(p); } }));
  };
  const b = ask?.bill;
  const dialog = ask && b ? (
    <Modal top title="Add to today's bill?" onClose={() => ask.done(null)} width="w-[440px]">
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink">
          <b>{b.customer}</b> already has a bill today. Add this order to it, or start a new bill?
        </p>
        <button type="button" autoFocus onClick={() => ask.done({ appendTo: b.id })}
          className="flex items-center gap-3 rounded-lg border-2 border-brand bg-brand-soft px-3 py-2.5 text-left hover:bg-sel">
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-semibold text-brand-2">Add to {b.docNo}</span>
            <span className="block text-[12px] text-ink-soft">
              Billed {fmtTime(b.docDate, tz)} · {fmt(b.grandTotal, sym)} so far{b.orders > 0 ? ` · ${b.orders} order${b.orders > 1 ? "s" : ""}` : ""}
              {Number(b.grandTotal) - Number(b.paidTotal) > 0.005 ? ` · ${fmt(Number(b.grandTotal) - Number(b.paidTotal), sym)} due` : " · paid"}
            </span>
          </span>
          <span className="text-brand">→</span>
        </button>
        <button type="button" onClick={() => ask.done({ appendTo: null })}
          className="flex items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-left hover:bg-zebra">
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-semibold">New bill</span>
            <span className="block text-[12px] text-ink-soft">This order gets its own invoice number</span>
          </span>
          <span className="text-ink-soft">→</span>
        </button>
        <div className="flex justify-end"><button type="button" onClick={() => ask.done(null)} className="rounded-md px-3 py-1.5 text-[12.5px] text-ink-soft hover:bg-zebra">Cancel</button></div>
      </div>
    </Modal>
  ) : null;
  return { choose, dialog };
}
