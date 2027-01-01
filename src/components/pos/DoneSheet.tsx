"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { useConfirm } from "@/components/ui/useConfirm";
import { Sheet } from "./Sheet";
import { printAgain, useCounterPrinter } from "./receipt-print";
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
  const printer = useCounterPrinter();

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (document.querySelector("[data-modal-top]")) return; // "Receipt not printed" is open over it: read that first
      if (e.key === "Escape") {
        e.preventDefault();
        onNew();
      } else if (e.key === "Enter" && (!done.isOrder || done.quick)) {
        e.preventDefault();
        onNew();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onNew, done.isOrder, done.quick]);

  const due = Number(done.due ?? 0) > 0.005 ? Number(done.due) : 0;
  return (
    <Sheet title={done.tokenNo ? `Token #${done.tokenNo}` : due > 0 ? (due >= Number(done.total) - 0.005 ? "On credit" : "Part paid") : "Paid"} onClose={onNew} width="w-[420px]" zIndex="z-[210]">
      <div className="text-center">
        <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-brand-soft text-2xl text-accent">✓</div>
        {done.tokenNo ? (
          <div className="mb-2">
            <span className="text-[13px] text-ink-soft">Token</span>
            <div className="text-[44px] font-bold leading-none tracking-tight text-brand">#{done.tokenNo}</div>
          </div>
        ) : (
          <div className="text-[15px] font-semibold tabular-nums text-ink-soft">{done.docNo}</div>
        )}
        <div className="mt-1 text-[30px] font-semibold tabular-nums tracking-tight">{fmt(done.total, sym)}</div>
        {due > 0 && !done.isOrder && <div className="mt-1 text-[15px] font-semibold text-accent-2">Still to pay: <span className="tabular-nums">{fmt(due, sym)}</span></div>}
        {Number(done.change) > 0 && (
          <div className="mt-1 text-[15px] text-accent">
            Change to return: <b className="tabular-nums">{fmt(done.change, sym)}</b>
          </div>
        )}
      </div>

      {done.delivered && (
        <div className="mt-4 rounded-lg border border-[#c9d9f8] bg-brand-soft p-2.5 text-center text-[14px] font-semibold text-accent-2">
          ✓ Completed
        </div>
      )}

      {!done.delivered && done.deliverOrderId != null && onDeliver && (
        <div className="mt-4">
          <Button
            variant="money"
            className="!h-11 w-full !text-[15px]"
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
            {delivering ? "Saving…" : "Hand over"}
          </Button>
          {!done.kitchenDone && (
            <p className="mt-1 text-center text-[13px] text-ink-soft">The station is still working — handing over now clears it from the station screen.</p>
          )}
        </div>
      )}

      {done.isOrder && !done.quick && onCompleteOrder && (
        <div className="mt-4">
          <Button
            variant="money"
            className="!h-11 w-full !text-[15px]"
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
            {completing ? "Completing…" : "Complete order"}
          </Button>
        </div>
      )}

      <div className="mt-3 grid grid-cols-3 gap-2">
        <Button variant="secondary" onClick={() => printAgain(done.id, printer)}>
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
          Next customer
        </Button>
      </div>
      {confirmDialog}
    </Sheet>
  );
}

