"use client";
import { useRef, useState } from "react";
import { Choice, Field, Input, Textarea } from "@/components/ui";
import { useConfirm } from "@/components/ui/useConfirm";
import type { ActionResult } from "@/lib/validation/common";
import { STORE_PAGE_TITLES, STORE_PAGES, MAX_PAGE_CHARS, type StorePage, type StoreSettings } from "@/lib/store/rules";
import { setStoreBrandImageAction } from "@/app/(app)/store/actions";
import { Note, fieldError, useRun } from "./StoreUI";

/**
 * docs/27 §5b — Store settings › Look & pages (mock-up docs/mockups/shop-front.html, screen 9): what a shop front shows
 * besides the catalogue. The logo and the app icon upload on their own (straight away); the rest saves with the form.
 */

/** same as storeImageUrl (lib/store/images.ts is server-only) */
const imgUrl = (key: string | null) => (key ? `/api/store/v1/images/${key}` : null);

function BrandPicture({ which, label, hint, initialKey, square, disabled }: { which: "logo" | "icon"; label: string; hint: string; initialKey: string | null; square?: boolean; disabled: boolean }) {
  const [url, setUrl] = useState(imgUrl(initialKey));
  const [err, setErr] = useState<string | undefined>();
  const input = useRef<HTMLInputElement>(null);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const put = async (file: File | null) => {
    setErr(undefined);
    const r = await run(() => setStoreBrandImageAction({ which, file }), file ? `${label} saved` : `${label} removed`);
    if (r.ok) setUrl(r.data.url);
    else setErr(fieldError(r, "file")?.[0] ?? r.error.message);
  };
  const remove = async () => {
    if (await ask({ title: `Remove the ${label.toLowerCase()}?`, message: "The shop front stops showing it straight away.", confirmLabel: "Remove" })) await put(null);
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13.5px] font-medium text-ink-soft">{label}</span>
      <button type="button" disabled={disabled || busy} onClick={() => input.current?.click()}
        className={`grid h-[84px] place-items-center overflow-hidden rounded-lg border border-dashed border-line bg-zebra text-[13px] font-medium text-accent hover:border-accent ${square ? "aspect-square w-[84px]" : "w-full"}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {url ? <img src={url} alt="" className="max-h-full max-w-full object-contain p-1.5" /> : busy ? "Saving…" : "+ Pick"}
      </button>
      <span className="text-[12px] text-ink-soft">{hint}</span>
      {url && !disabled && <span className="flex gap-3 text-[13px]"><button type="button" onClick={() => input.current?.click()} className="font-medium text-accent">Change</button><button type="button" onClick={remove} className="font-medium text-stop">Remove</button></span>}
      {err && <span className="text-[12.5px] text-stop">{err}</span>}
      <input ref={input} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void put(f); }} />
      {confirmDialog}
    </div>
  );
}

export function LookCard({ f, set, res, canManage }: { f: StoreSettings; set: (p: Partial<StoreSettings>) => void; res: ActionResult<unknown> | null; canManage: boolean }) {
  const [page, setPage] = useState<StorePage>("about");
  const err = (k: string) => fieldError(res, k);
  const choose = <K extends "corners" | "font" | "cards">(k: K, opts: Array<[StoreSettings[K], string]>) => (
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${opts.length}, minmax(0, 1fr))` }}>
      {opts.map(([v, l]) => <Choice key={v} on={f[k] === v} onClick={() => set({ [k]: v } as Partial<StoreSettings>)}>{l}</Choice>)}
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr]">
        <BrandPicture which="logo" label="Store logo" hint="Wide or square · PNG with a clear background looks best · 3 MB" initialKey={f.logoKey} disabled={!canManage} />
        <BrandPicture which="icon" label="App icon" square hint="Square, 512 × 512 · the logo when empty" initialKey={f.iconKey} disabled={!canManage} />
        <Field label="Second colour" error={err("secondaryColor")} hint="Banners and highlights; empty = a shade of the main colour">
          <span className="flex gap-2"><input type="color" value={f.secondaryColor || "#e8743b"} onChange={(e) => set({ secondaryColor: e.target.value })} aria-label="Pick the second colour" className="h-[38px] w-11 shrink-0 cursor-pointer rounded-lg border border-line bg-white p-1" />
            <Input value={f.secondaryColor} onChange={(e) => set({ secondaryColor: e.target.value })} maxLength={7} placeholder="—" className="font-mono" /></span>
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Corners</span>{choose("corners", [["rounded", "Rounded"], ["square", "Square"]])}</div>
        <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Font</span>{choose("font", [["inter", "Inter"], ["poppins", "Poppins"], ["serif", "Serif"]])}</div>
        <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Products on a phone</span>{choose("cards", [["grid", "Two a row"], ["list", "List"]])}</div>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_1.4fr]">
        <Field label={`Title on Google (${f.seoTitle.length}/70)`} error={err("seoTitle")} hint="Empty: the shop name and the line under it"><Input value={f.seoTitle} onChange={(e) => set({ seoTitle: e.target.value })} maxLength={70} placeholder="e.g. Fresh chicken & fish delivered in Kakkanad" /></Field>
        <Field label={`Description on Google and WhatsApp previews (${f.seoDescription.length}/170)`} error={err("seoDescription")}><Input value={f.seoDescription} onChange={(e) => set({ seoDescription: e.target.value })} maxLength={170} placeholder="One or two sentences about the shop" /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {(["instagram", "facebook", "youtube", "website"] as const).map((k) => (
          <Field key={k} label={{ instagram: "Instagram", facebook: "Facebook", youtube: "YouTube", website: "Other website" }[k]} error={err(`social.${k}`)}>
            <Input value={f.social[k]} onChange={(e) => set({ social: { ...f.social, [k]: e.target.value } })} maxLength={300} placeholder={k === "website" ? "https://…" : `${k}.com/yourshop`} />
          </Field>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-[13.5px] font-medium text-ink-soft">Pages in the footer</span>
        <div className="grid grid-cols-4 gap-1.5">
          {STORE_PAGES.map((p) => <Choice key={p} on={page === p} onClick={() => setPage(p)}>{STORE_PAGE_TITLES[p]}{f.pages[p] ? "" : " · empty"}</Choice>)}
        </div>
        <Textarea rows={7} value={f.pages[page]} onChange={(e) => set({ pages: { ...f.pages, [page]: e.target.value } })} maxLength={MAX_PAGE_CHARS}
          placeholder={"## Delivery\nWe deliver around Kakkanad from 8 am to 9 pm.\n- Free above ₹500\n- Cash on delivery\n\nQuestions? [WhatsApp us](https://wa.me/919876543210)"} />
        {err(`pages.${page}`) && <span className="text-[12.5px] text-stop">{err(`pages.${page}`)}</span>}
        <Note>An empty page isn&apos;t shown. Simple formatting: a line starting with ## is a heading, - starts a list, [text](https://…) is a link. {f.pages[page].length}/{MAX_PAGE_CHARS}</Note>
      </div>
    </div>
  );
}
