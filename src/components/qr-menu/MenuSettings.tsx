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

export function MenuSettings({ initial, business, icon, color, link, hours, canEdit }: { initial: { shopName: string; tagline: string; install: boolean; order: QrOrderSettings }; /** opening hours can be set (Online store) */ hours: boolean; business: string; icon: string | null; color: string; link: string | null; canEdit: boolean }) {
  const [f, setF] = useState(initial);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const o = f.order, set = (p: Partial<QrOrderSettings>) => setF({ ...f, order: { ...o, ...p } });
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
            <Line label="Name"><Ask label="Name" value={o.name} onChange={(name) => set({ name })} /></Line>
            <Line label="Phone number" hint="With one, the order goes on that customer. Without, on the walk-in customer"><Ask label="Phone number" value={o.phone} onChange={(phone) => set({ phone })} /></Line>
            <Line label="Pay later" hint="Guests order without choosing a payment, and pay the staff"><Toggle on={o.payLater} label="Pay later" disabled={!canEdit || !o.cash} onChange={(payLater) => set({ payLater })} /></Line>
            <Line label="Cash at the table" hint={o.payLater && o.cash ? undefined : "At least one way to pay stays on"}><Toggle on={o.cash} label="Cash at the table" disabled={!canEdit || !o.payLater} onChange={(cash) => set({ cash })} /></Line>
            <Line label="Guests can cancel until you accept"><Toggle on={o.cancel} label="Guests can cancel until you accept" disabled={!canEdit} onChange={(cancel) => set({ cancel })} /></Line>
            {(hours || o.shopHours) && <Line label="Only in opening hours" hint="The hours set in Online store settings"><Toggle on={o.shopHours} label="Only in opening hours" disabled={!canEdit} onChange={(shopHours) => set({ shopHours })} /></Line>}
          </>}
          {fieldError(res, "order.payLater") && <p className="text-stop">{fieldError(res, "order.payLater")}</p>}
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
