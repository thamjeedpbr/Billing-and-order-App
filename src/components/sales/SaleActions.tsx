"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addSalePayment, cancelSale } from "@/lib/services/sales";
import { Button } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

import {
  CollectPaymentModal,
  type PaymentMethodOption,
  type PaymentAccountOption,
  type PaymentCustomerInfo,
  type PaymentLineItem,
} from "@/components/payments/CollectPaymentModal";

export function SalePayForm({
  id,
  due,
  methods,
  accounts,
  customer,
  sym,
}: {
  id: number;
  due: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  customer?: PaymentCustomerInfo | null;
  sym: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();

  if (due <= 0.005) return null;
  if (!open) {
    return (
      <Button variant="money" onClick={() => setOpen(true)} hotkey="F8">
        Receive payment
      </Button>
    );
  }

  return (
    <CollectPaymentModal
      title={`Receive Payment — Invoice #${id}`}
      total={due.toFixed(2)}
      sym={sym}
      methods={methods}
      accounts={accounts}
      customer={customer}
      canCredit={false}
      busy={pending}
      confirmLabel="Record Payment"
      onClose={() => setOpen(false)}
      onConfirm={(pays: PaymentLineItem[]) => {
        start(async () => {
          const nowStr = new Date().toISOString();
          let hadError = false;
          let count = 0;
          for (const p of pays) {
            if (Number(p.amount) > 0) {
              const r = await addSalePayment({
                id,
                amount: Number(p.amount),
                paymentMethodId: p.paymentMethodId,
                accountId: p.accountId ?? null,
                paidAt: nowStr,
                referenceNo: p.referenceNo || null,
              });
              if (!r.ok) {
                toast(r.error.message, "error");
                hadError = true;
                break;
              }
              count++;
            }
          }
          if (!hadError && count > 0) {
            toast("Payment recorded successfully");
            setOpen(false);
            router.refresh();
          }
        });
      }}
    />
  );
}
export function CancelSaleButton({ id }: { id: number }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <Button variant="ghost" className="!text-red-700" onClick={() => setOpen(true)}>Cancel invoice</Button>
    <ConfirmDialog open={open} title="Cancel invoice" message="Cancel this invoice? Stock returns to the batches it came from and its payments are removed." confirmLabel="Cancel invoice" pending={pending} onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await cancelSale({ id, reason: null }); setOpen(false); if (r.ok) { toast("Invoice cancelled"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
export function PrintButton({ id }: { id: number }) { return <Button variant="secondary" onClick={() => window.open(`/print/sales/${id}`, "_blank", "width=420,height=700")}>Print receipt</Button>; }
