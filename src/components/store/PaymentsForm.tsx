"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Input, PageHeader } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmtDateTime } from "@/lib/format";
import type { ActionResult } from "@/lib/validation/common";
import type { PaymentAccountView } from "@/lib/services/online-pay-settings";
import { checkPaymentAccountAction, disconnectPaymentAccountAction, savePaymentAccountAction } from "@/app/(app)/store/actions";
import { Note, Toggle, fieldError, useRun } from "./StoreUI";

type Mode = "test" | "live";

/**
 * docs/27 §7d — Online store › Online payments (mock-up docs/mockups/razorpay-and-permissions.html screen G): the
 * shop's own Razorpay keys for Test and for Live, the webhook address to paste in Razorpay, and where customers may
 * pay online. Secrets are write-only: the screen shows their last four characters.
 */
export function PaymentsForm({ store, accounts, initialMode, timeZone, currency }: { /** has the Online store; without it only the QR menu takes payments (docs/41) */ store: boolean; accounts: { test: PaymentAccountView; live: PaymentAccountView }; initialMode: Mode; timeZone: string; currency: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode);
  const a = accounts[mode];
  const blank = (v: PaymentAccountView) => ({ keyId: v.keyId, keySecret: "", webhookSecret: "", onCheckout: v.onCheckout, onBills: v.onBills, onlineOnly: v.onlineOnly, whenLess: v.whenLess });
  const [f, setF] = useState(() => blank(a));
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const err = (k: string) => fieldError(res, k);
  const pick = (m: Mode) => { setMode(m); setF(blank(accounts[m])); setRes(null); router.replace(`/store/payments?mode=${m}`, { scroll: false }); };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(() => savePaymentAccountAction({ mode, ...f, keySecret: f.keySecret || null, webhookSecret: f.webhookSecret || null }));
    setRes(r);
    if (r.ok) {
      const c = r.data.check;
      if (c && !c.ok) toast(`Saved, but Razorpay refused the keys: ${c.error}`, "error");
      else toast(c ? "Saved — the keys work" : "Saved");
      set({ keySecret: "", webhookSecret: "" });
    }
  };
  const check = () => run(() => checkPaymentAccountAction({ mode }), (d) => (d.ok ? "The keys work" : undefined)).then((r) => { if (r.ok && !r.data.ok) toast(r.data.error, "error"); });
  const disconnect = async () => {
    if (!confirm(`Disconnect the ${mode} Razorpay keys? Customers can't pay online${mode === "test" ? " with test keys" : ""} until keys are saved again. Payments already taken stay in the books.`)) return;
    const r = await run(() => disconnectPaymentAccountAction({ mode }), "Disconnected");
    if (r.ok) setF(blank({ ...a, keyId: "", connected: false }));
  };
  const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => toast("Copied"));

  return (
    <form onSubmit={save} className="flex flex-col gap-3" data-hotkey-form>
      <PageHeader title="Online payments" subtitle="Customers pay into your own Razorpay account: UPI, cards, netbanking, wallets."
        actions={<div className="inline-flex overflow-hidden rounded-lg border border-line bg-white text-[13.5px]" role="tablist" aria-label="Keys">
          {(["test", "live"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => pick(m)}
              className={`px-3.5 py-1.5 font-medium ${mode === m ? "bg-brand text-white" : "text-ink hover:bg-sel"}`}>{m === "test" ? "Test" : "Live"}{accounts[m].connected ? " ✓" : ""}</button>
          ))}
        </div>} />
      <div className="grid gap-3 lg:grid-cols-[1.25fr_1fr]">
        <Card>
          <h2>Razorpay {mode === "test" ? "test" : "live"} keys {a.connected ? (a.checkError ? <span className="ml-1 rounded bg-stop-soft px-1.5 text-[12px] font-semibold text-stop">Not working</span> : <span className="ml-1 rounded bg-brand-soft px-1.5 text-[12px] font-semibold text-brand">Connected</span>) : <span className="ml-1 rounded bg-zebra px-1.5 text-[12px] font-semibold text-ink-soft">Not connected</span>}</h2>
          <p className="-mt-1 mb-2 text-[12.5px] text-ink-soft">
            {mode === "test" ? "For trying it out, so no real money is taken: Test store keys, and the QR menu on Test keys. Razorpay › switch to Test Mode › Account & Settings › API keys." : "Real money: Live store keys, and the QR menu. Razorpay › Account & Settings › API keys (Live Mode)."}
          </p>
          <div className="flex flex-col gap-2.5">
            <Field label="Key ID" error={err("keyId")}><Input value={f.keyId} onChange={(e) => set({ keyId: e.target.value })} placeholder={mode === "test" ? "rzp_test_…" : "rzp_live_…"} className="font-mono" autoComplete="off" spellCheck={false} /></Field>
            <Field label="Key secret" error={err("keySecret")} hint={a.connected ? "Saved. Paste a new one only to replace it." : "Shown once by Razorpay when the key is made"}>
              <Input type="password" value={f.keySecret} onChange={(e) => set({ keySecret: e.target.value })} placeholder={a.secretTail ? `•••••••••••• ${a.secretTail}` : a.connected ? "•••••••••••• saved" : ""} className="font-mono" autoComplete="off" />
            </Field>
            <Field label="Webhook secret" error={err("webhookSecret")} hint="The secret you type when adding the webhook in Razorpay. Without it, a payment counts only when the customer's phone comes back from Razorpay.">
              <Input type="password" value={f.webhookSecret} onChange={(e) => set({ webhookSecret: e.target.value })} placeholder={a.webhookTail ? `•••••••••••• ${a.webhookTail}` : a.webhookSet ? "•••••••••••• saved" : "Not set"} className="font-mono" autoComplete="off" />
            </Field>
            {a.webhookUrl && (
              <Field label="Webhook address" hint="Razorpay › Account & Settings › Webhooks › Add: this address, your webhook secret, and the events payment.captured, payment.failed, refund.processed, refund.failed">
                <div className="flex gap-2"><Input readOnly value={a.webhookUrl} className="font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} /><Button type="button" variant="secondary" onClick={() => copy(a.webhookUrl!)}>Copy</Button></div>
              </Field>
            )}
            {a.connected && (a.checkError
              ? <div className="rounded-md bg-stop-soft px-2.5 py-2 text-[13px] text-stop">Razorpay said: {a.checkError}</div>
              : a.checkedAt ? <div className="rounded-md bg-brand-soft px-2.5 py-2 text-[13px] text-brand">✓ The keys work · checked {fmtDateTime(a.checkedAt, timeZone)}</div> : null)}
            {a.connected && <div className="flex gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={check}>Check the keys</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={disconnect} className="!text-stop">Disconnect</Button>
            </div>}
          </div>
        </Card>
        <div className="flex flex-col gap-3">
          {!store ? <Note>Guests pay online from the QR menu when it is switched on in <Link href="/qr-menu/settings" className="text-accent">QR menu settings</Link>.</Note> : <Card>
            <h2>Where customers can pay online</h2>
            <div className="flex flex-col divide-y divide-line-soft text-[13.5px]">
              <Row t="Pay online at checkout" s="Shown first on the review screen" on={f.onCheckout} set={(v) => set({ onCheckout: v, onlineOnly: v && f.onlineOnly })} />
              <Row t="Pay bills online" s="Signed-in customers: Account › To pay, and each bill" on={f.onBills} set={(v) => set({ onBills: v })} />
              <Row t="Online payment only" s="Hide cash on delivery and pay at pickup" on={f.onlineOnly} set={(v) => set({ onlineOnly: v })} disabled={!f.onCheckout} />
            </div>
          </Card>}
          <Card>
            <h2>When the weighed bill comes to less</h2>
            <p className="-mt-1 mb-2 text-[12.5px] text-ink-soft">More than was paid: the rest is collected on delivery, as a normal due.</p>
            <div className="grid grid-cols-2 gap-1.5 text-[13.5px]">
              {(["refund", "keep"] as const).map((w) => (
                <button key={w} type="button" onClick={() => set({ whenLess: w })} className={`rounded-lg border px-3 py-2 text-left ${f.whenLess === w ? "border-accent bg-brand-soft font-semibold text-brand" : "border-line bg-white"}`}>
                  {w === "refund" ? "Refund the difference" : "Keep it for the next order"}
                  <span className="block text-[12px] font-normal text-ink-soft">{w === "refund" ? "Back to the same UPI / card, through Razorpay" : "As the customer's advance (wallet)"}</span>
                </button>
              ))}
            </div>
          </Card>
          <Note>Payments come in under the payment method <b>Razorpay</b> (made for you), into an account named Razorpay. When Razorpay pays out to your bank, enter it as a transfer. Online payment is in {currency}; Razorpay&apos;s fees are yours.</Note>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => router.push(store ? "/store" : "/qr-menu/settings")}>Cancel</Button>
        <Button type="submit" disabled={busy} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : a.connected ? "Save" : "Connect"}</Button>
      </div>
    </form>
  );
}

function Row({ t, s, on, set, disabled }: { t: string; s: string; on: boolean; set: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`flex items-center gap-3 py-2 ${disabled ? "opacity-60" : ""}`}>
      <span className="flex-1"><b className="font-semibold">{t}</b><span className="block text-[12.5px] text-ink-soft">{s}</span></span>
      <Toggle on={on} onChange={set} disabled={disabled} label={t} />
    </label>
  );
}
