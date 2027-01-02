"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Field, Input, PageHeader, Select } from "@/components/ui";
import { fieldError, Note, Thumb, Toggle, useRun } from "@/components/store/StoreUI";
import { toast } from "@/components/ui/toast";
import { saveMenuSettingsAction, setMenuIconAction } from "@/app/(app)/qr-menu/actions";
import type { ActionResult } from "@/lib/validation/common";
import type { AskFor, QrOrderSettings } from "@/lib/qr-menu/order";
import { PickFile } from "./ArrangeModals";

const Line = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => <div className="flex min-h-12 items-center justify-between gap-3 border-b border-line-soft py-1.5"><span>{label}{hint && <span className="block text-[12.5px] text-ink-soft">{hint}</span>}</span>{children}</div>;
const Ask = ({ label, value, onChange }: { label: string; value: AskFor; onChange: (v: AskFor) => void }) => <Select aria-label={label} className="!w-36 shrink-0" value={value} onChange={(e) => onChange(e.target.value as AskFor)}><option value="off">Don&apos;t ask</option><option value="optional">Optional</option><option value="must">Must fill</option></Select>;

/** Any picture as a 512 px square PNG on the header colour, whole and centred: what a phone's home screen needs. */
async function squareIcon(file: File, bg: string): Promise<File> {
  const bmp = await createImageBitmap(file), c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d")!, k = 512 / Math.max(bmp.width, bmp.height), w = bmp.width * k, h = bmp.height * k;
  g.fillStyle = bg; g.fillRect(0, 0, 512, 512); g.drawImage(bmp, (512 - w) / 2, (512 - h) / 2, w, h);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
  if (!blob) throw new Error("no picture");
  return new File([blob], "icon.png", { type: "image/png" });
}

export function MenuSettings({ initial, business, icon, color, link, hours, keys, canPayKeys, canEdit }: { initial: { shopName: string; tagline: string; install: boolean; order: QrOrderSettings }; /** opening hours can be set (Online store) */ hours: boolean; /** Razorpay keys connected */ keys: { live: boolean; test: boolean; webhook: boolean }; canPayKeys: boolean; business: string; icon: string | null; color: string; link: string | null; canEdit: boolean }) {
  const [f, setF] = useState(initial);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const o = f.order, ways = [o.payLater, o.cash, o.online === "on"].filter(Boolean).length, set = (p: Partial<QrOrderSettings>) => setF({ ...f, order: { ...o, ...p } });
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const save = async () => setRes(await run(() => saveMenuSettingsAction(f), "Saved"));
  const setIcon = async (file: File | null) => {
    let png: File | null = null;
    try { png = file && (await squareIcon(file, color)); } catch { return toast("This picture can't be opened. Use a JPG or PNG.", "error"); }
    await run(() => setMenuIconAction({ file: png }), png ? "Icon saved" : "Icon removed");
  };
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="QR menu settings" subtitle={dirty ? "Not saved yet" : undefined} actions={canEdit ? <Button type="button" data-hotkey="save" hotkey="Ctrl+S" disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : "Save"}</Button> : undefined} />
      <fieldset disabled={!canEdit} className="flex max-w-2xl flex-col gap-3">
        <section className="gbox flex flex-col gap-3 p-4">
          <h2 className="text-[15px] font-semibold">Shown to guests</h2>
          <Field label="Shop name" error={fieldError(res, "shopName")}><Input value={f.shopName} maxLength={60} placeholder={business} onChange={(e) => setF({ ...f, shopName: e.target.value })} /></Field>
          <Field label="Line under the name" error={fieldError(res, "tagline")}><Input value={f.tagline} maxLength={80} placeholder="Example: Fresh from our kitchen" onChange={(e) => setF({ ...f, tagline: e.target.value })} /></Field>
        </section>
        <section className="gbox flex flex-col p-4 text-[14px]">
          <h2 className="mb-1 text-[15px] font-semibold">Ordering</h2>
          <Line label="Take orders from the menu" hint="Off: guests can read the menu, not order"><Toggle on={o.on} label="Take orders from the menu" disabled={!canEdit} onChange={(on) => set({ on })} /></Line>
          {o.on && <>
            <Line label="Name" hint="Name and phone number are asked the same way at tables and on menu links"><Ask label="Name" value={o.name} onChange={(name) => set({ name })} /></Line>
            <Line label="Phone number" hint="With one, the order goes on that customer. Without, on the walk-in customer. Off also hides Sign in"><Ask label="Phone number" value={o.phone} onChange={(phone) => set({ phone })} /></Line>
            <Line label="Pay later" hint="Guests order without choosing a payment, and pay the staff"><Toggle on={o.payLater} label="Pay later" disabled={!canEdit || (o.payLater && ways < 2)} onChange={(payLater) => set({ payLater })} /></Line>
            <Line label="Cash at the table" hint={ways > 1 ? undefined : "At least one way to pay stays on"}><Toggle on={o.cash} label="Cash at the table" disabled={!canEdit || (o.cash && ways < 2)} onChange={(cash) => set({ cash })} /></Line>
            <Line label="Pay now with Razorpay" hint={o.online === "test" ? "Only for trying it: guests can order without really paying" : o.online === "on" ? "UPI, cards and net banking. Your screens ring once the money is in" : "UPI, cards and net banking, into your own Razorpay account"}>
              <Select aria-label="Pay now with Razorpay" className="!w-36 shrink-0" value={o.online} onChange={(e) => set({ online: e.target.value as QrOrderSettings["online"] })}><option value="off" disabled={ways < 2 && o.online === "on"}>Off</option><option value="on" disabled={!keys.live}>On</option><option value="test" disabled={!keys.test || (ways < 2 && o.online === "on")}>Test keys</option></Select>
            </Line>
            {(!keys.live || (o.online === "on" && !keys.webhook)) && <p className="border-b border-line-soft py-2 text-[12.5px] text-ink-soft">{!keys.live ? "To switch it on, connect your live Razorpay keys" : "Add the webhook too, so a payment counts even if the guest's phone loses its connection"} {canPayKeys ? <>in <Link href="/store/payments" className="text-accent">Online payments</Link>.</> : "in Online payments. Someone with that permission can do it."}</p>}
            <Line label="Guests can cancel until you accept"><Toggle on={o.cancel} label="Guests can cancel until you accept" disabled={!canEdit} onChange={(cancel) => set({ cancel })} /></Line>
            <Line label="Ask for notifications after ordering" hint="Guests who agree get a message when their order is accepted, ready or not accepted"><Toggle on={o.notify} label="Ask for notifications after ordering" disabled={!canEdit} onChange={(notify) => set({ notify })} /></Line>
            <Line label="Ask to receive offers" hint={o.notify ? "A box beside it, not ticked. Only guests who tick it can be sent an offer" : "Needs the notifications question above"}><Toggle on={o.notify && o.offers} label="Ask to receive offers" disabled={!canEdit || !o.notify} onChange={(offers) => set({ offers })} /></Line>
            {(hours || o.shopHours) && <Line label="Only in opening hours" hint="The hours set in Online store settings"><Toggle on={o.shopHours} label="Only in opening hours" disabled={!canEdit} onChange={(shopHours) => set({ shopHours })} /></Line>}
          </>}
          {["order.payLater", "order.online"].map((k) => fieldError(res, k) && <p key={k} className="text-stop">{fieldError(res, k)}</p>)}
          <p className="mt-2 text-[12.5px] text-ink-soft">New orders ring on your screens. Change the sound and who hears it in <Link href="/settings/order-alerts" className="text-accent">Order alerts</Link>.</p>
        </section>
        <section className="gbox flex flex-col gap-3 p-4">
          <h2 className="text-[15px] font-semibold">Install on the phone</h2>
          <div className="flex items-center justify-between gap-3 text-[14px]"><span>Offer to install on the first visit<span className="block text-[12.5px] text-ink-soft">Guests can close it. It is not offered again for 30 days.</span></span><Toggle on={f.install} label="Offer to install" disabled={!canEdit} onChange={(install) => setF({ ...f, install })} /></div>
          <div className="flex items-center gap-3"><Thumb url={icon} size={56} /><div className="flex flex-wrap items-center gap-2"><PickFile label={icon ? "Change icon" : "Add icon"} disabled={busy} onFile={setIcon} />{icon && <Button type="button" variant="ghost" disabled={busy} onClick={() => setIcon(null)}>Remove</Button>}<span className="text-[12.5px] text-ink-soft">{icon ? "" : "Without one, a bowl in your colours is used."}</span></div></div>
        </section>
        {canEdit && <Button type="button" className="sm:hidden" disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : "Save"}</Button>}
        {link ? <Note>The menu without a table, for your website or social pages: <a href={link} target="_blank" rel="noreferrer" className="break-all text-accent">{link}</a></Note> : <Note>The menu gets its own link after you add products or tables.</Note>}
      </fieldset>
    </div>
  );
}
