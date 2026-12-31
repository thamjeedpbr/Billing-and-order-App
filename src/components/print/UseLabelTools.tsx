"use client";
import type { LabelEl } from "@/lib/labels";
import type { LabelUse } from "@/lib/label-kinds";
import { isAndroidApp, printPage } from "@/lib/desktop";
import { printUseLabelsAction } from "@/app/(app)/products/labels/actions";
import { PreviewSwitch, useAutoPrint, usePrintWait } from "./auto-print";
import { BluetoothPrinting } from "./BluetoothPrinting";
import { LabelPrinterBox, type LabelPrinterOption, type LabelSend } from "./LabelPrinterBox";

/**
 * Under a used-phone price tag / repair sticker printed on a label template (never printed): which template (links
 * keep the page's other params), copies, what is wrong, Print, and "Print to label printer". The label printer gets
 * the same labels, rebuilt on the server from the phone / job (`printUseLabelsAction`); `els` are this page's label
 * elements, so the browser can draw the lines in other scripts for it.
 */
export function UseLabelTools({ use, id, qty, one, t, templates, current, keep, printers, els, warnings, autoPrint, copies }: {
  /** layoutTest: a repair sticker layout with made-up details (`id` = the layout) */ use: LabelUse | "layoutTest"; id: number; qty: number; one: boolean; t: string | null;
  /** `id` as `?t=` takes it: a template's number, or "L12" for a repair sticker layout */ templates: Array<{ id: number | string; name: string; media: string }>; current: number | string | null; keep: Record<string, string | null>;
  printers: LabelPrinterOption[]; els: LabelEl[]; warnings: string[]; autoPrint: boolean; copies: boolean;
}) {
  // prints once loaded, unless "Show print preview" is on (then Print below)
  useAutoPrint(autoPrint, () => void printPage(), 400);
  const { ready, wait, choosable } = usePrintWait();
  const href = (over: Record<string, string | null>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ ...keep, ...over })) if (v) u.set(k, v); const s = u.toString(); return s ? `?${s}` : "?"; };
  const send: LabelSend = ({ printerId, glyphs, download }) => printUseLabelsAction({ use, id, qty, one, t, printerId, glyphs, download });
  const blocked = use === "layoutTest" || templates.find((x) => x.id === current)?.media === "roll" ? null : "A label printer needs a roll template — pick one above.";
  const chip = (on: boolean) => `rounded border px-2.5 py-1 ${on ? "border-accent bg-sel font-semibold text-accent" : "border-line bg-white hover:border-accent"}`;
  return (
    <div className="no-print mx-auto mt-3 flex max-w-xl flex-col gap-2 px-2 text-[12px]">
      {/* Android has one screen: this page replaced the app, so it collects the tablet's own Bluetooth jobs itself */}
      {ready && isAndroidApp() && printers.some((p) => p.connection === "bluetooth") && <BluetoothPrinting />}
      {use !== "layoutTest" && <div className="flex flex-wrap items-center justify-center gap-1.5">
        <span className="text-ink-soft">Label:</span>
        {templates.map((x) => <a key={x.id} className={chip(x.id === current)} href={href({ t: String(x.id) })}>{x.name}</a>)}
        <a className={chip(false)} href={href({ t: "builtin" })}>Built-in layout</a>
      </div>}
      {copies && (
        <div className="flex items-center justify-center gap-2">
          <span>{qty} cop{qty === 1 ? "y" : "ies"}{use === "repairSticker" && !one ? " of each" : ""}</span>
          <a className={chip(false)} href={href({ qty: String(Math.min(qty + 1, 50)) })}>+1</a>
          {qty > 1 && <a className={chip(false)} href={href({ qty: qty - 1 > 1 ? String(qty - 1) : null })}>−1</a>}
        </div>
      )}
      {warnings.length > 0 && <ul className="rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-amber-900">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <div className="flex justify-center gap-2">
        <button type="button" autoFocus={wait === "window"} onClick={() => printPage()} className={wait === "window" ? "rounded bg-[#2563eb] px-4 py-1 font-semibold text-white" : "rounded border border-line bg-white px-3 py-1"}>Print</button>
        <button type="button" onClick={() => window.close()} className="rounded border border-line bg-white px-3 py-1">Close</button>
      </div>
      {choosable && autoPrint && <PreviewSwitch />}
      {printers.length > 0 && <div className="bg-white"><LabelPrinterBox printers={printers} blocked={blocked} texts={() => els} send={send} /></div>}
    </div>
  );
}
