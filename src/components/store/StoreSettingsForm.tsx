"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { EditorLayout } from "@/components/ui/EditorLayout";
import { PhoneInput } from "@/components/phone/PhoneInput";
import type { ActionResult } from "@/lib/validation/common";
import type { StoreSettings } from "@/lib/store/rules";
import { saveStoreSettingsAction } from "@/app/(app)/store/actions";
import { Note, Toggle, fieldError, useRun } from "./StoreUI";
import { LookCard } from "./StoreLook";
import { AccountCard, CheckoutCard } from "./StoreCheckout";

/** docs/27 — Store settings (mock-up screen 6): the usual editor, Save at the bottom (Ctrl+S). */

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function StoreSettingsForm({ initial, businessName, locations, timeZone, sym, canSettings, canCheckout, upiId }: {
  initial: StoreSettings; businessName: string; locations: Array<{ id: number; name: string }>; timeZone: string; sym: string;
  /** docs/27 §7f: ecommerce.settings (the shop, hours, delivery, look) and ecommerce.checkout (Checkout, Customer account) */
  canSettings: boolean; canCheckout: boolean; upiId: string | null;
}) {
  const canManage = canSettings || canCheckout;
  const router = useRouter();
  const [f, setF] = useState<StoreSettings>(initial);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const set = (p: Partial<StoreSettings>) => setF((x) => ({ ...x, ...p }));
  const err = (k: string) => fieldError(res, k);
  // hours are stored by weekday number (0 = Sunday, like Date.getDay()); the screen starts the week on Monday
  const byDay = (d: number) => f.hours.find((h) => h.day === d)!;
  const setDay = (d: number, p: Partial<StoreSettings["hours"][number]>) => set({ hours: f.hours.map((h) => (h.day === d ? { ...h, ...p } : h)) });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    // the logo / icon / daily limit are not the form's to send (they save on their own, or are a platform knob)
    const { logoKey: _l, iconKey: _i, otpDailyLimit: _o, blockedPhones: _b, ...input } = f;
    void _l; void _i; void _o; void _b;
    const r = await run(() => saveStoreSettingsAction(input), "Store settings saved");
    setRes(r);
    if (r.ok) setF(r.data);
  };

  return (
    <form onSubmit={save} className="contents" data-hotkey-form>
      <EditorLayout backHref="/store" title="Store settings" subtitle="What the shop front shows about your shop, and how it takes orders" hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
        footer={<div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={() => router.push("/store")}>Cancel</Button>
          <Button type="submit" className="flex-1" disabled={!canManage || busy} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : "Save"}</Button>
        </div>}
        side={<fieldset disabled={!canSettings} className="contents">
          <section className="flex flex-col gap-2.5 border-b border-line-soft p-3">
            <h3 className="text-[14px] font-semibold">Delivery &amp; pickup</h3>
            <label className="flex items-center gap-2 text-[14px] font-medium"><Toggle on={f.delivery.enabled} onChange={(v) => set({ delivery: { ...f.delivery, enabled: v } })} label="Delivery" />Delivery</label>
            {f.delivery.enabled && (
              <div className="grid grid-cols-3 gap-2">
                <Field label={`Charge (${sym})`} error={err("delivery.charge")}><Input type="number" step="any" min="0" value={f.delivery.charge} onChange={(e) => set({ delivery: { ...f.delivery, charge: e.target.value } })} placeholder="Free" /></Field>
                <Field label="Free above" error={err("delivery.freeAbove")}><Input type="number" step="any" min="0" value={f.delivery.freeAbove} onChange={(e) => set({ delivery: { ...f.delivery, freeAbove: e.target.value } })} placeholder="—" /></Field>
                <Field label="Min. order" error={err("delivery.minOrder")}><Input type="number" step="any" min="0" value={f.delivery.minOrder} onChange={(e) => set({ delivery: { ...f.delivery, minOrder: e.target.value } })} placeholder="—" /></Field>
              </div>
            )}
            <label className="flex items-center gap-2 text-[14px] font-medium"><Toggle on={f.pickup.enabled} onChange={(v) => set({ pickup: { enabled: v } })} label="Pickup" />Pickup from the shop</label>
            {err("delivery") && <span className="text-[12.5px] text-stop">{err("delivery")}</span>}
          </section>
          <section className="flex flex-col gap-1 border-b border-line-soft p-3">
            <h3 className="text-[14px] font-semibold">How customers pay</h3>
            <Checkbox label="Cash on delivery" checked={f.payments.cod} onChange={(e) => set({ payments: { ...f.payments, cod: e.target.checked } })} />
            <Checkbox label="Pay at pickup" checked={f.payments.payAtPickup} onChange={(e) => set({ payments: { ...f.payments, payAtPickup: e.target.checked } })} />
            <span className="text-[12.5px] text-ink-soft">Online payment (UPI, cards): Online store › Online payments.</span>
            {err("payments") && <span className="text-[12.5px] text-stop">{err("payments")}</span>}
          </section>
          <section className="flex flex-col gap-2.5 p-3">
            <h3 className="text-[14px] font-semibold">Stock</h3>
            <Field label="Stock from" error={err("locationId")} hint={"\"In stock\" counts this shop's free stock (on hand − held for orders)"}>
              <Select value={f.locationId ?? ""} onChange={(e) => set({ locationId: Number(e.target.value) || null })}>
                <option value="">{locations[0] ? `The first shop (${locations[0].name})` : "—"}</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">On the shop front</span>
              <div className="grid grid-cols-2 gap-1.5"><Choice on={f.showStock === "status"} onClick={() => set({ showStock: "status" })}>In / Out of stock</Choice><Choice on={f.showStock === "hide"} onClick={() => set({ showStock: "hide" })}>Don&apos;t show</Choice></div>
            </div>
          </section>
        </fieldset>}>
        <div className="flex max-w-[860px] flex-col gap-3">
          {!canSettings && <Note>Your role can change only the Checkout and Customer account cards.</Note>}
          {canSettings && !canCheckout && <Note>Your role can&apos;t change the Checkout and Customer account cards.</Note>}
          <fieldset disabled={!canSettings} className="contents">
          <Card>
            <h2>Store</h2>
            <div className="flex flex-col gap-3">
              <label className="flex items-center gap-2.5"><Toggle on={f.live} onChange={(v) => set({ live: v })} label="Store on" />
                <span><b className="font-semibold">{f.live ? "The store is on" : "The store is off"}</b><span className="block text-[12.5px] text-ink-soft">{f.live ? "Live keys answer your website and app." : "Live keys get \"store switched off\". Test keys keep working, so your developer can keep building."}</span></span></label>
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_180px]">
                <Field label="Shop name" error={err("name")} hint="Empty: the business name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={businessName} maxLength={80} /></Field>
                <Field label="Line under the name" error={err("tagline")}><Input value={f.tagline} onChange={(e) => set({ tagline: e.target.value })} placeholder="e.g. Fresh cuts, delivered" maxLength={160} /></Field>
                <Field label="Main colour" error={err("primaryColor")}>
                  <span className="flex gap-2"><input type="color" value={f.primaryColor} onChange={(e) => set({ primaryColor: e.target.value })} aria-label="Pick the colour" className="h-[38px] w-11 shrink-0 cursor-pointer rounded-lg border border-line bg-white p-1" />
                    <Input value={f.primaryColor} onChange={(e) => set({ primaryColor: e.target.value })} maxLength={7} className="font-mono" /></span>
                </Field>
              </div>
              <Field label="Notice" error={err("notice")} hint="One line at the top of the shop front; empty for none"><Input value={f.notice} onChange={(e) => set({ notice: e.target.value })} placeholder="e.g. Closed on 25 Dec" maxLength={200} /></Field>
            </div>
          </Card>
          <Card>
            <h2>Contact</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Phone" error={err("phone")}><PhoneInput defaultValue={f.phone} onPhoneChange={(v) => set({ phone: v })} /></Field>
              <Field label="WhatsApp" error={err("whatsapp")}><PhoneInput defaultValue={f.whatsapp} onPhoneChange={(v) => set({ whatsapp: v })} /></Field>
              <Field label="Email" error={err("email")}><Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} maxLength={120} /></Field>
              <div className="sm:col-span-3"><Field label="Address" error={err("address")}><Textarea rows={2} value={f.address} onChange={(e) => set({ address: e.target.value })} maxLength={300} /></Field></div>
            </div>
          </Card>
          <Card>
            <h2>Opening hours</h2>
            <div className="grid max-w-[460px] grid-cols-[48px_44px_1fr_1fr] items-center gap-x-3 gap-y-1.5 text-[14px]">
              {[1, 2, 3, 4, 5, 6, 0].map((d, i) => { const h = byDay(d); return [
                <b key={`l${d}`} className="font-semibold">{DAYS[i]}</b>,
                <Toggle key={`t${d}`} on={!h.closed} onChange={(v) => setDay(d, { closed: !v })} label={`${DAYS[i]} open`} />,
                h.closed ? <span key={`c${d}`} className="col-span-2 text-ink-soft">Closed</span> : <Input key={`o${d}`} type="time" value={h.open} onChange={(e) => setDay(d, { open: e.target.value })} aria-label={`${DAYS[i]} opens`} className="!h-8" />,
                h.closed ? null : <Input key={`x${d}`} type="time" value={h.close} onChange={(e) => setDay(d, { close: e.target.value })} aria-label={`${DAYS[i]} closes`} className="!h-8" />,
              ]; })}
            </div>
            <div className="mt-2"><Note>In the business&apos;s time zone ({timeZone}). A close time before the open time runs past midnight. The API tells the shop front whether it is open now.</Note></div>
            {err("hours") && <span className="text-[12.5px] text-stop">{err("hours")}</span>}
          </Card>
          </fieldset>
          <fieldset disabled={!canCheckout} className="contents">
          <Card>
            <h2>Checkout</h2>
            <CheckoutCard f={f} set={set} res={res} canManage={canCheckout} />
          </Card>
          <Card>
            <h2>Customer account</h2>
            <AccountCard f={f} set={set} upiId={upiId} />
          </Card>
          </fieldset>
          <fieldset disabled={!canSettings} className="contents">
          <Card>
            <h2>Look &amp; pages</h2>
            <LookCard f={f} set={set} res={res} canManage={canSettings} />
          </Card>
          </fieldset>
        </div>
      </EditorLayout>
    </form>
  );
}
