"use client";
import { useEffect, useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { zatcaArchiveSummaryRead } from "./actions";

type Opt = { id: number; name: string };
type Sum = Awaited<ReturnType<typeof zatcaArchiveSummaryRead>>;
const WHICH = [
  { v: "zatca", label: "What ZATCA holds", hint: "cleared XML for B2B, ours for B2C" },
  { v: "own", label: "Ours as signed", hint: "" },
  { v: "both", label: "Both", hint: "B2B bills get two files" },
] as const;
const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);

/** Settings › ZATCA › Bills › Download XML archive (ZIP) — docs/mockups/zatca-phase-c.html §2, docs/36 L3. */
export function ArchiveButton({ shops, units, from, to }: { shops: Opt[]; units: Opt[]; from: string; to: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>Download XML archive (ZIP)</Button>
      {open && <ArchiveDialog shops={shops} units={units} from={from} to={to} onClose={() => setOpen(false)} />}
    </>
  );
}

function ArchiveDialog({ shops, units, from: from0, to: to0, onClose }: { shops: Opt[]; units: Opt[]; from: string; to: string; onClose: () => void }) {
  const month = () => { const d = new Date(); const y = d.getFullYear(), m = d.getMonth(); const p = (n: number) => String(n).padStart(2, "0"); return [`${y}-${p(m + 1)}-01`, `${y}-${p(m + 1)}-${p(new Date(y, m + 1, 0).getDate())}`]; };
  const [f, setF] = useState({ from: from0 || month()[0]!, to: to0 || month()[1]!, loc: "", unit: "", which: "zatca" });
  // the counts for the filters shown; stale (another `key`) while the new ones load
  const key = JSON.stringify(f);
  const [got, setGot] = useState<{ key: string; sum: Sum | null; err: string } | null>(null);
  useEffect(() => {
    let live = true;
    zatcaArchiveSummaryRead(JSON.parse(key)).then((r) => { if (live) setGot({ key, sum: r, err: "" }); })
      .catch(() => { if (live) setGot({ key, sum: null, err: "Could not count the bills — try again." }); });
    return () => { live = false; };
  }, [key]);
  const sum = got?.key === key ? got.sum : null;
  const err = got?.key === key ? got.err : "";
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const href = `/settings/zatca/archive?${new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString()}`;
  const blocked = !sum || sum.bills === 0 || sum.tooMany;
  return (
    <Modal title="Download XML archive" onClose={onClose} width="w-[540px]">
      <div className="flex flex-col gap-3 text-[13px]">
        <p className="text-ink-soft">ZATCA asks you to keep every e-invoice&apos;s XML for 6 years and show it on audit.</p>
        <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">From</span><Input type="date" value={f.from} onChange={set("from")} /></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">To</span><Input type="date" value={f.to} onChange={set("to")} /></label>
          {shops.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Shop</span><Select value={f.loc} onChange={set("loc")}><option value="">All shops</option>{shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></label>}
          {units.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Device</span><Select value={f.unit} onChange={set("unit")}><option value="">All devices</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></label>}
        </div>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-[11px] text-ink-soft">Which XML</legend>
          {WHICH.map((w) => (
            <label key={w.v} className="flex items-center gap-2">
              <input type="radio" name="which" value={w.v} checked={f.which === w.v} onChange={set("which")} />
              <span>{w.label}{w.hint && <span className="text-ink-soft"> ({w.hint})</span>}</span>
            </label>
          ))}
        </fieldset>
        <div className="rounded-md border border-line-soft bg-zebra px-3 py-2 text-[12.5px]" aria-live="polite">
          {err ? <span className="text-stop">{err}</span> : !sum ? <span className="text-ink-soft">Counting…</span> : (
            <div className="flex flex-col gap-0.5">
              <span><b>Bills {sum.bills.toLocaleString("en")}</b> (B2C {sum.b2c.toLocaleString("en")} · B2B {sum.b2b.toLocaleString("en")}){sum.bills > 0 && <> · about {mb(sum.bytes)}</>}</span>
              {sum.rejected > 0 && <span>Rejected {sum.rejected} — included, marked in the index</span>}
              <span className={sum.notSigned ? "text-stop" : "text-ink-soft"}>Not signed {sum.notSigned}{sum.notSigned ? " — not in the archive; sign them from Bills › Not signed" : ""}</span>
              {sum.tooMany && <b className="text-stop">At most 10,000 bills in one file — pick a shorter period.</b>}
            </div>
          )}
        </div>
        <p className="text-[12px] text-ink-soft">One file per bill, named bill no._UUID.xml, in a folder per shop, with index.csv. The download is noted in the activity log.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {blocked ? <Button disabled>Download</Button> : <a href={href} onClick={() => setTimeout(onClose, 300)} className="inline-flex h-[38px] items-center justify-center rounded-lg border border-brand bg-brand px-3.5 text-[14px] font-semibold text-white hover:bg-brand-2">Download</a>}
        </div>
      </div>
    </Modal>
  );
}
