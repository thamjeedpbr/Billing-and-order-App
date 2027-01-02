"use client";
import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Button, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Toggle } from "@/components/store/StoreUI";
import type { PosOrders, PosSettings } from "@/lib/pos-orders";
import { savePosSettingsAction } from "@/lib/services/order-actions";
import { Radio, Row, Rows } from "./SettingRows";

/** Settings › POS settings (docs/43 §3.1). The print choices show once the ORDER button is on. */
export function PosSettingsForm({ initial, india, kitchen, recipes, noUpi, allNoUpi }: { initial: PosSettings; india: boolean; kitchen: boolean; /** the Manufacturing module is on, so products can have recipes */ recipes: boolean; /** shops with no UPI ID */ noUpi: string[]; allNoUpi: boolean }) {
  const router = useRouter();
  const [all, setAll] = useState(initial); const [err, setErr] = useState<string | null>(null); const [busy, start] = useTransition();
  const v = all.orders, set = (p: Partial<PosOrders>) => setAll((x) => ({ ...x, orders: { ...x.orders, ...p } }));
  const save = () => start(async () => {
    setErr(null);
    const r = await savePosSettingsAction(all);
    if (r.ok) { toast("Saved"); router.refresh(); } else setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message);
  });
  const pick = <K extends keyof PosOrders>(key: K, value: PosOrders[K], label: ReactNode, hint?: ReactNode) => (
    <Row as="label" label={label} hint={hint}><Radio name={key} checked={v[key] === value} onChange={() => set({ [key]: value } as Partial<PosOrders>)} /></Row>
  );
  const on = v.button !== "off";
  return (
    <form className="max-w-[640px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Rows title="ORDER button: take the order now, the money later">
        {pick("button", "off", "Off", "The POS makes bills. Kitchen items can still be sent")}
        {pick("button", "beside", "ORDER and PAY", "The cashier picks for each customer. An order can print a slip for the customer and one for the kitchen")}
        {pick("button", "only", "ORDER only", "Every sale starts as an order and is paid from ORDERS")}
      </Rows>
      {on && <>
        <Rows title="When an order is taken">
          <Row label="Print an order bill for the customer" hint="Items, prices and the total, with the token. It is not a tax bill and has no bill number"><Toggle label="Print an order bill" on={v.printBill} onChange={(printBill) => set({ printBill })} /></Row>
          <Row as="label" label="Heading on the order bill" hint="For example Order bill or Estimate"><Input value={v.heading} maxLength={40} onChange={(e) => set({ heading: e.target.value })} className="!w-44" /></Row>
          {india && <Row label="QR code to pay" red={v.qr && noUpi.length > 0} hint={v.qr && noUpi.length > 0
            ? <>{allNoUpi ? "No UPI ID yet, so no code prints." : `No UPI ID for ${noUpi.join(", ")}, so no code prints there.`} <Link href="/payments/accounts" className="font-semibold underline">Add it to the payment account</Link></>
            : "The customer scans and pays the amount due. Check the money came, then tap PAY: a scan does not mark it paid"}><Toggle label="QR code to pay" on={v.qr} onChange={(qr) => set({ qr })} /></Row>}
        </Rows>
        <Rows title="Kitchen slip (KOT): the order details for the kitchen">
          {pick("kot", "off", "No slip", kitchen ? "For a kitchen that works from its screen" : undefined)}
          {pick("kot", "kitchen", "On the kitchen's own printer", "Set the printer in Settings › Kitchen stations")}
          {pick("kot", "counter", "On this counter's printer, after the order bill", "For one printer. Orders from the QR menu and the online store still go to the kitchen's printer")}
        </Rows>
        {v.kot === "counter" && <Rows title="On that slip">
          {pick("kotItems", "kitchen", "Kitchen items only", "Products marked to go through a kitchen. An order with none of them prints no kitchen slip")}
          {pick("kotItems", "all", "Every item")}
        </Rows>}
      </>}
      {recipes && <Rows title="Recipe on the kitchen slip (KOT)">
        <Row label="Print the preparation instructions" hint="What you wrote under How to prepare on the recipe prints below the item, on the kitchen's printer and on this counter's. Each recipe can be switched off on its own"><Toggle label="Print the preparation instructions" on={v.kotInstructions} onChange={(kotInstructions) => set({ kotInstructions })} /></Row>
      </Rows>}
      <Rows title="Print the bill after payment">
        {pick("afterPay", "always", "Always", "The cashier can still take the money without printing. A device can switch it off: More › Print the receipt")}
        {pick("afterPay", "ask", "Ask each time")}
        {pick("afterPay", "never", "Never", "Print stays on the last screen")}
      </Rows>
      {kitchen && <Rows title="WEIGH button on orders">
        {pick("weigh", "weight", "Only for items sold by weight")}
        {pick("weigh", "always", "For every kitchen order")}
        {pick("weigh", "never", "Never")}
      </Rows>}
      <Rows title="Cash register">
        <Row label="Open the cash register before billing" hint="Each cashier opens it with the cash in the drawer and closes it at the end. The report covers what was sold in between. Until it is open, the POS takes no orders and no money"><Toggle label="Open the cash register before billing" on={all.requireRegister} onChange={(requireRegister) => setAll((x) => ({ ...x, requireRegister }))} /></Row>
      </Rows>
      <Rows title="The shop's day">
        <Row as="label" label="The day starts at" hint="Open past midnight? With 4:00 am, a bill made at 1:30 am counts in the day before, on the POS, the dashboard and the reports. The date printed on the bill, and tax returns, keep the calendar date">
          <Select value={all.dayStart} onChange={(e) => setAll((x) => ({ ...x, dayStart: Number(e.target.value) }))} className="!w-40">{Array.from({ length: 12 }, (_, h) => <option key={h} value={h}>{h === 0 ? "12 midnight" : `${h}:00 am`}</option>)}</Select>
        </Row>
      </Rows>
      {err && <div className="mb-3"><Alert>{err}</Alert></div>}
      <Button type="submit" disabled={busy || JSON.stringify(all) === JSON.stringify(initial)} hotkey="Ctrl+S" data-hotkey="save" className="max-sm:!h-14 max-sm:w-full">{busy ? "Saving…" : "Save"}</Button>
    </form>
  );
}
