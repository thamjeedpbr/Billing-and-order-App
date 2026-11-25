"use client";
import { useState, type ReactNode } from "react";
import { Choice, Field, Input } from "@/components/ui";
import { PhoneText } from "@/components/phone/PhoneText";
import type { ActionResult } from "@/lib/validation/common";
import { CHECKOUT_LABELS, CHECKOUT_MODES, type CheckoutMode, type StoreSettings } from "@/lib/store/rules";
import { unblockNumberAction } from "@/app/(app)/store/actions";
import { Note, Toggle, fieldError, useRun } from "./StoreUI";

/**
 * docs/27 §7b — Store settings › Checkout (mock-up docs/mockups/guest-checkout.html): sign-in only, guest only or
 * both, the guest limits, and the numbers blocked from an online order (unblocked here, straight away).
 */

const HINT: Record<CheckoutMode, string> = {
  signin: "A WhatsApp code before every order. The customer's saved addresses and past orders come with it.",
  guest: "No codes: the customer types their name and address. An order on a number you already have goes on that customer.",
  both: "The customer chooses: a code to use their saved details, or carry on without one.",
};

export function CheckoutCard({ f, set, res, canManage }: { f: StoreSettings; set: (p: Partial<StoreSettings>) => void; res: ActionResult<unknown> | null; canManage: boolean }) {
  const err = (k: string) => fieldError(res, k);
  const [blocked, setBlocked] = useState(f.blockedPhones);
  const { run, busy } = useRun();
  const unblock = async (phone: string) => {
    const r = await run(() => unblockNumberAction({ phone }), "Number unblocked");
    if (r.ok) setBlocked((b) => b.filter((x) => x !== r.data.phone));
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="text-[13.5px] font-medium text-ink-soft">How customers order</span>
        <div className="grid grid-cols-3 gap-1.5">
          {CHECKOUT_MODES.map((m) => <Choice key={m} on={f.checkout === m} onClick={() => set({ checkout: m })}>{CHECKOUT_LABELS[m]}</Choice>)}
        </div>
        <Note>{HINT[f.checkout]}</Note>
      </div>
      {f.checkout !== "signin" && (
        <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
          <Field label="Guest orders a day (whole store)" error={err("guestDailyLimit")} hint="Without a code; 3 an hour per number">
            <Input type="number" min={1} max={10000} value={String(f.guestDailyLimit)} onChange={(e) => set({ guestDailyLimit: Number(e.target.value) || 0 })} />
          </Field>
          <label className="flex items-center gap-2.5 self-center text-[14px]"><Toggle on={f.guestPin} onChange={(v) => set({ guestPin: v })} label="Pin required" />
            <span><b className="font-semibold">Pin on the map for delivery</b><span className="block text-[12.5px] text-ink-soft">A guest puts a pin where to deliver, so the rider finds the door.</span></span></label>
        </div>
      )}
      <Note>A guest order on a number you already have goes on that customer. Their name and saved addresses don&apos;t change, and nothing about them is shown on the shop front.</Note>
      {blocked.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-[13.5px] font-medium text-ink-soft">Blocked numbers ({blocked.length})</span>
          <div className="flex flex-wrap gap-1.5">
            {blocked.map((p) => (
              <span key={p} className="inline-flex items-center gap-2 rounded-lg border border-line bg-zebra px-2 py-1 text-[13px]">
                <PhoneText value={p} />
                {canManage && <button type="button" disabled={busy} onClick={() => unblock(p)} className="font-medium text-accent">Unblock</button>}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * docs/27 §7c — Store settings › Customer account (mock-up docs/mockups/customer-account.html): what a customer sees
 * after the WhatsApp code. Guests and the order link never see any of it.
 */
export function AccountCard({ f, set, upiId }: { f: StoreSettings; set: (p: Partial<StoreSettings>) => void; upiId: string | null }) {
  const row = (on: boolean, onChange: (v: boolean) => void, title: string, hint: ReactNode, disabled = false) => (
    <label className={`flex items-start gap-2.5 border-b border-line py-2.5 text-[14px] last:border-b-0 ${disabled ? "opacity-60" : ""}`}>
      <Toggle on={on} onChange={onChange} label={title} disabled={disabled} />
      <span><b className="font-semibold">{title}</b><span className="block text-[12.5px] text-ink-soft">{hint}</span></span>
    </label>
  );
  return (
    <div className="flex flex-col">
      <Note>What a customer sees after signing in with the WhatsApp code. Guests and the order link never see any of it.</Note>
      {row(f.accountBills, (v) => set({ accountBills: v }), "Bills and what's due",
        "Every final bill and return on the customer's number, online and at the counter, with what is still to pay. Never drafts, staff notes, costs or the credit limit.")}
      {row(f.accountStatement, (v) => set({ accountStatement: v }), "Payments and statement",
        "Money received and paid back, and the statement: the same figures as the customer's statement here.")}
      {row(f.accountUpi && !!upiId, (v) => set({ accountUpi: v }), "Pay by UPI",
        upiId
          ? <>A Pay by UPI button opens the customer&apos;s UPI app with <b className="font-medium text-ink">{upiId}</b> and the amount. It marks nothing paid: record the payment when it arrives.</>
          : <>Add a UPI ID to a payment account (Payments › Accounts) to show this button.</>,
        !upiId || !f.accountBills)}
      {row(f.accountAdvance, (v) => set({ accountAdvance: v }), "Show the advance you hold",
        "Off: an advance shows only as a negative balance on the statement. On: the account says how much you hold for them.", !f.accountBills)}
    </div>
  );
}
