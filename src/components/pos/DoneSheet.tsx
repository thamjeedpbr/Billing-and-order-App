"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { useConfirm } from "@/components/ui/useConfirm";
import { Sheet } from "./Sheet";
import type { Done } from "./types";

export function DoneSheet({
  done,
  sym,
  onNew,
  onCompleteOrder,
  onDeliver,
}: {
  done: Done;
  sym: string;
  onNew: () => void;
  onCompleteOrder?: (orderId: number) => Promise<void>;
  onDeliver?: (orderId: number, force: boolean) => Promise<void>;
}) {
  const [completing, setCompleting] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const { ask, confirmDialog } = useConfirm();

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onNew();
      } else if (e.key === "Enter" && !done.isOrder) {
        e.preventDefault();
        onNew();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onNew, done.isOrder]);

  return (
    <Sheet title={done.tokenNo ? `Order Token #${done.tokenNo}` : "Sale complete"} onClose={onNew} width="w-[420px]" zIndex="z-[210]">
      <div className="text-center">
        <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-green-50 text-2xl text-accent">✓</div>
        {done.tokenNo ? (
          <div className="mb-2">
            <span className="text-[12px] uppercase tracking-wider text-ink-soft">Token Number</span>
            <div className="text-[44px] font-black text-brand leading-none">#{done.tokenNo}</div>
          </div>
        ) : (
          <div className="font-mono text-[15px] font-semibold">{done.docNo}</div>
        )}
        <div className="mt-1 text-[28px] font-bold tabular-nums">{fmt(done.total, sym)}</div>
        {Number(done.change) > 0 && (
          <div className="mt-1 text-[15px] text-accent">
            Change to return: <b className="tabular-nums">{fmt(done.change, sym)}</b>
          </div>
        )}
      </div>

      {done.delivered && (
        <div className="mt-4 rounded-md border border-green-200 bg-green-50 p-2.5 text-center text-[14px] font-bold text-green-800">
          ✓ Delivered to customer
        </div>
      )}

      {!done.delivered && done.deliverOrderId != null && onDeliver && (
        <div className="mt-4">
          <Button
            variant="money"
            className="w-full py-2.5 text-[15px] font-bold shadow-sm"
            disabled={delivering}
            title={done.kitchenDone ? "Hand the order to the customer" : "The kitchen is still working — this completes it anyway"}
            onClick={async () => {
              setDelivering(true);
              try {
                if (!done.kitchenDone && !(await ask({ title: "Kitchen is still working", message: "Kitchen is still working on this order. Deliver it anyway?\n\nIt will be removed from the kitchen screen.", confirmLabel: "Deliver anyway" }))) return;
                await onDeliver(done.deliverOrderId!, !done.kitchenDone);
              } finally {
                setDelivering(false);
              }
            }}
          >
            {delivering ? "Saving…" : "✓ Mark delivered"}
          </Button>
          {!done.kitchenDone && (
            <p className="mt-1 text-center text-[12px] text-ink-soft">Kitchen is still working — delivering now clears it from the kitchen screen.</p>
          )}
        </div>
      )}

      {done.isOrder && onCompleteOrder && (
        <div className="mt-4">
          <Button
            variant="money"
            className="w-full py-2.5 text-[15px] font-bold shadow-sm"
            disabled={completing}
            onClick={async () => {
              setCompleting(true);
              try {
                await onCompleteOrder(done.id);
              } finally {
                setCompleting(false);
              }
            }}
          >
            {completing ? "Completing order..." : "✓ Complete Order"}
          </Button>
        </div>
      )}

      <div className="mt-3 grid grid-cols-3 gap-2">
        <Button variant="secondary" onClick={() => window.open(`/print/sales/${done.id}`, "_blank", "width=420,height=700")}>
          Print
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            const url = done.isOrder ? `/sales/orders/${done.id}` : `/sales/${done.id}`;
            window.open(url, "_self");
          }}
        >
          {done.isOrder ? "View order" : "View"}
        </Button>
        <Button onClick={onNew} hotkey={done.isOrder ? undefined : "Enter"}>
          New sale
        </Button>
      </div>
      {confirmDialog}
    </Sheet>
  );
}

