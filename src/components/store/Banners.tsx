"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Choice, Field, Input, Select } from "@/components/ui";
import { useConfirm } from "@/components/ui/useConfirm";
import { useTimeZone } from "@/components/phone/CountryContext";
import { shrinkImage } from "@/components/used-devices/shrink";
import { fmtDate } from "@/lib/format";
import type { ActionResult } from "@/lib/validation/common";
import { deleteBannerAction, saveBannerAction } from "@/app/(app)/store/actions";
import { Note, Toggle, fieldError, useRun } from "./StoreUI";

/** docs/27 — Banners (mock-up screen 5): the slider at the top of the shop front, in order, and the side panel's editor. */

export type BannerView = {
  id: number; imageUrl: string; title: string | null; subtitle: string | null; linkType: "none" | "category" | "product" | "url"; linkRef: string | null;
  startsOn: string | null; endsOn: string | null; sortOrder: number; isActive: boolean;
};
type Names = { categories: Record<number, string>; products: Record<number, string> };

/** What the shop shows today: Live, Starts …, Ended or Off. */
export function bannerState(b: BannerView, today: string, day: (d: string) => string = (d) => d): { label: string; tone: "blue" | "neutral" | "green"; live: boolean } {
  if (!b.isActive) return { label: "Off", tone: "neutral", live: false };
  if (b.endsOn && b.endsOn < today) return { label: "Ended", tone: "neutral", live: false };
  if (b.startsOn && b.startsOn > today) return { label: `Starts ${day(b.startsOn)}`, tone: "green", live: false };
  return { label: "Live", tone: "blue", live: true };
}

const linkText = (b: Pick<BannerView, "linkType" | "linkRef">, names: Names) =>
  b.linkType === "category" ? <>Opens category <b>{names.categories[Number(b.linkRef)] ?? "(removed)"}</b></>
  : b.linkType === "product" ? <>Opens product <b>{names.products[Number(b.linkRef)] ?? "(not online)"}</b></>
  : b.linkType === "url" ? <>Opens <span className="font-mono text-[12px]">{b.linkRef}</span></> : <>No link</>;

export function BannerBoard({ banners, today, names, canManage, editHref, openId }: { banners: BannerView[]; today: string; names: Names; canManage: boolean; editHref: string; openId: number | null }) {
  const tz = useTimeZone();
  const { run, busy } = useRun();
  const move = async (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= banners.length) return;
    const order = [...banners]; [order[i], order[j]] = [order[j]!, order[i]!];
    for (const [k, b] of order.entries()) {
      const want = (k + 1) * 10;
      if (b.sortOrder === want) continue;
      const r = await run(() => saveBannerAction({ ...b, sortOrder: want, file: null }));
      if (!r.ok) return;
    }
  };
  const dates = (b: BannerView) => (b.startsOn || b.endsOn ? `${b.startsOn ? fmtDate(b.startsOn, tz) : "now"} – ${b.endsOn ? fmtDate(b.endsOn, tz) : "no end"}` : "Always");
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {banners.map((b, i) => {
        const st = bannerState(b, today, (d) => fmtDate(d, tz));
        return (
          <div key={b.id} className={`overflow-hidden rounded-[10px] border bg-white ${openId === b.id ? "border-accent ring-2 ring-accent/20" : "border-line"} ${st.live ? "" : "opacity-70"}`}>
            <Link href={editHref.replace("__ID__", String(b.id))} scroll={false} className="relative block aspect-[8/3] bg-zebra">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={b.imageUrl} alt={b.title ?? ""} className="h-full w-full object-cover" />
              {(b.title || b.subtitle) && <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 to-transparent px-3 pb-2 pt-6 text-white"><b className="block truncate text-[15px]">{b.title}</b><span className="block truncate text-[12.5px] opacity-90">{b.subtitle}</span></span>}
            </Link>
            <div className="flex flex-col gap-1 px-3 py-2 text-[13px] text-ink-soft">
              <div className="flex items-center gap-2 text-ink"><Badge tone={st.tone}>{st.label}</Badge><span className="min-w-0 truncate">{i + 1} · {linkText(b, names)}</span>
                {canManage && <span className="ml-auto flex shrink-0">
                  <button type="button" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label="Move earlier" className="rounded px-1.5 hover:bg-zebra disabled:opacity-30">←</button>
                  <button type="button" disabled={busy || i === banners.length - 1} onClick={() => move(i, 1)} aria-label="Move later" className="rounded px-1.5 hover:bg-zebra disabled:opacity-30">→</button>
                </span>}
              </div>
              <span>{dates(b)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BannerForm({ b, nextOrder, categories, products, closeHref }: {
  b: BannerView | null; nextOrder: number; categories: Array<{ id: number; name: string; parentId: number | null }>; products: Array<{ id: number; name: string }>; closeHref: string;
}) {
  const router = useRouter();
  const [f, setF] = useState({
    title: b?.title ?? "", subtitle: b?.subtitle ?? "", linkType: b?.linkType ?? ("none" as BannerView["linkType"]), linkRef: b?.linkRef ?? "",
    startsOn: b?.startsOn ?? "", endsOn: b?.endsOn ?? "", isActive: b?.isActive ?? true,
  });
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(b?.imageUrl ?? null);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const parent = (id: number | null) => categories.find((c) => c.id === id)?.name;

  const choose = (x: File | undefined) => { if (!x) return; setFile(x); setPreview(URL.createObjectURL(x)); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(async () => saveBannerAction({ id: b?.id ?? null, ...f, linkRef: f.linkType === "none" ? null : f.linkRef, sortOrder: b?.sortOrder ?? nextOrder, file: file ? await shrinkImage(file) : null }), b ? "Banner saved" : "Banner added");
    setRes(r);
    if (r.ok) router.push(closeHref, { scroll: false });
  };
  const remove = async () => {
    if (!b || !(await ask({ title: "Delete this banner?", message: "It leaves the slider straight away, and its picture is deleted.", confirmLabel: "Delete banner" }))) return;
    const r = await run(() => deleteBannerAction({ id: b.id }), "Banner deleted");
    if (r.ok) router.push(closeHref, { scroll: false });
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-3" data-hotkey-form>
      <div className="flex flex-col gap-1">
        <span className="text-[13.5px] font-medium text-ink-soft">Picture <span className="text-[12px] font-normal">· wide, e.g. 1600 × 600 · JPG, PNG or WebP, 3 MB</span></span>
        <button type="button" onClick={() => input.current?.click()} className="relative block aspect-[8/3] w-full overflow-hidden rounded-lg border border-dashed border-line bg-zebra text-[13px] font-medium text-accent hover:border-accent">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {preview ? <img src={preview} alt="" className="h-full w-full object-cover" /> : "+ Pick the banner picture"}
        </button>
        {preview && <button type="button" onClick={() => input.current?.click()} className="self-start text-[13px] font-medium text-accent">Change picture</button>}
        {fieldError(res, "file") && <span className="text-[12.5px] text-stop">{fieldError(res, "file")}</span>}
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      <Field label="Title" error={fieldError(res, "title")}><Input value={f.title} onChange={(e) => set({ title: e.target.value })} maxLength={80} placeholder="Optional" /></Field>
      <Field label="Line under it" error={fieldError(res, "subtitle")}><Input value={f.subtitle} onChange={(e) => set({ subtitle: e.target.value })} maxLength={160} placeholder="Optional" /></Field>
      <div className="flex flex-col gap-1">
        <span className="text-[13.5px] font-medium text-ink-soft">A tap opens</span>
        <div className="grid grid-cols-4 gap-1.5">
          {([["none", "Nothing"], ["category", "A category"], ["product", "A product"], ["url", "A web address"]] as const).map(([v, l]) => (
            <Choice key={v} on={f.linkType === v} onClick={() => set({ linkType: v, linkRef: "" })}>{l}</Choice>
          ))}
        </div>
        {f.linkType === "category" && <Select value={f.linkRef} onChange={(e) => set({ linkRef: e.target.value })}><option value="">— pick a category —</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? `${parent(c.parentId)} › ` : ""}{c.name}</option>)}</Select>}
        {f.linkType === "product" && <Select value={f.linkRef} onChange={(e) => set({ linkRef: e.target.value })}><option value="">— pick a product —</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}
        {f.linkType === "url" && <Input value={f.linkRef} onChange={(e) => set({ linkRef: e.target.value })} placeholder="https://shop.example.com/offers" maxLength={500} />}
        {fieldError(res, "linkRef") && <span className="text-[12.5px] text-stop">{fieldError(res, "linkRef")}</span>}
        {f.linkType === "product" && products.length === 0 && <span className="text-[12.5px] text-ink-soft">Only products in the online store can be picked; none yet.</span>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Show from" error={fieldError(res, "startsOn")} hint="Empty: from now"><Input type="date" value={f.startsOn} onChange={(e) => set({ startsOn: e.target.value })} /></Field>
        <Field label="Until" error={fieldError(res, "endsOn")} hint="Empty: no end"><Input type="date" value={f.endsOn} onChange={(e) => set({ endsOn: e.target.value })} /></Field>
      </div>
      <label className="flex items-center gap-2 text-[14px]"><Toggle on={f.isActive} onChange={(v) => set({ isActive: v })} label="Shown" />Shown</label>
      <Note>Your website decides how the title and line sit on the picture. A web address must start with https://.</Note>
      <div className="sticky bottom-0 -mx-5 -mb-4 mt-1 flex gap-2 border-t border-line-soft bg-white px-5 py-3">
        {b && <Button type="button" variant="secondary" className="mr-auto !text-stop" disabled={busy} onClick={remove}>Delete</Button>}
        <Button type="submit" className="ml-auto" disabled={busy || (!b && !file)} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : b ? "Save" : "Add banner"}</Button>
      </div>
      {confirmDialog}
    </form>
  );
}
