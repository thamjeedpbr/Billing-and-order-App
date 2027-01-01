"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { Button, Checkbox, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { CHANNEL_LABEL, LOYALTY_CHANNELS, billPoints, earnText, fmtPts, type LoyaltySettings } from "@/lib/loyalty-config";
import type { LoyaltyRuleRow } from "@/lib/services/loyalty";
import { saveLoyaltyRuleAction, saveLoyaltySettingsAction, stopLoyaltyRuleAction } from "@/app/(app)/loyalty/actions";

type Cat = { id: number; name: string; parentId: number | null };
type Err = Record<string, string[]>;

/** A choice of two or three: blue when picked (mock-up "seg"). */
function Seg<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return <div className="flex flex-wrap gap-1.5">{options.map(([k, l]) => <Choice key={k} on={value === k} onClick={() => onChange(k)}>{l}</Choice>)}</div>;
}

const Row = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <div className="flex flex-wrap items-center gap-2 border-b border-line-soft py-2 last:border-b-0">
    <div className="w-[220px] shrink-0 text-[13px] text-ink-soft max-sm:w-full">{label}{hint && <span className="block text-[11.5px] text-ink-soft/80">{hint}</span>}</div>
    {children}
  </div>
);
const NumIn = ({ value, onChange, unit, w = "!w-24", err }: { value: number; onChange: (n: number) => void; unit?: string; w?: string; err?: string[] }) => (
  <span className="inline-flex items-center gap-1">
    <Input type="number" inputMode="decimal" step="any" min={0} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} className={`${w} text-right ${err ? "!border-stop" : ""}`} title={err?.[0]} />
    {unit && <span className="text-[12px] text-ink-soft">{unit}</span>}
  </span>
);

/** Settings › Loyalty (mock-up docs/mockups/loyalty.html §1): earning, spending, category rules. */
export function LoyaltySettingsForm({ initial, rules, categories, sym }: { initial: LoyaltySettings; rules: LoyaltyRuleRow[]; categories: Cat[]; sym: string }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [err, setErr] = useState<Err>({});
  const [pending, start] = useTransition();
  const [ruleOpen, setRuleOpen] = useState<null | { replace?: LoyaltyRuleRow; copy?: LoyaltyRuleRow }>(null);
  const { ask, confirmDialog } = useConfirm();
  const set = (p: Partial<LoyaltySettings>) => setV({ ...v, ...p });
  const active = rules.filter((r) => r.isActive), stopped = rules.filter((r) => !r.isActive);

  const save = () => start(async () => {
    const r = await saveLoyaltySettingsAction(v);
    if (r.ok) { setErr({}); toast(initial.startedAt ? "Saved" : "Saved — bills from now on earn points"); router.refresh(); }
    else { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); }
  });
  const stop = (r: LoyaltyRuleRow) => start(async () => {
    if (!(await ask({ title: "Stop this rule?", message: `${r.subCategory ?? r.category} goes back to the normal rate for new bills. Bills already made keep their points.`, confirmLabel: "Stop rule" }))) return;
    const res = await stopLoyaltyRuleAction({ id: r.id });
    if (res.ok) { toast("Rule stopped"); router.refresh(); } else toast(res.error.message, "error");
  });

  // the worked example under Earning: a phone and a case, as on the mock-up, priced to the business's rate
  const example = useMemo(() => {
    const snap = { earnPoints: String(v.earnPoints || 0), earnPer: String(v.earnPer || 1), count: v.count, rounding: v.rounding, minBill: String(v.minBill || 0), when: v.when,
      rules: active.map((r) => ({ id: r.id, categoryId: r.categoryId, subCategoryId: r.subCategoryId, earnPoints: r.earnPoints, earnPer: r.earnPer, mode: r.mode })) };
    const amt = new Decimal(v.earnPer || 100).mul(120);
    const pts = billPoints(snap, [{ amount: amt, categoryId: null, subCategoryId: null }], { counted: amt });
    return { amt, pts };
  }, [v, active]);

  return (
    <div className="flex flex-col gap-3 pb-16">
      {confirmDialog}
      {!initial.startedAt && <div className="rounded-lg border border-brand/40 bg-brand-soft px-3 py-2 text-[13px]">Set the rates and <b>Save</b> to start. Points are earned on bills made after the first save; older bills don&apos;t earn.</div>}
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="gbox p-3">
          <h3 className="mb-1 font-semibold">Earning</h3>
          <Row label="Points"><NumIn value={v.earnPoints} onChange={(n) => set({ earnPoints: n })} w="!w-20" err={err.earnPoints} /><span className="text-[13px] text-ink-soft">point(s) for every</span><NumIn value={v.earnPer} onChange={(n) => set({ earnPer: n })} unit={sym} err={err.earnPer} /><span className="text-[13px] text-ink-soft">spent</span></Row>
          <Row label="Points on repairs" hint={v.channels.repair ? "Parts and labour both count" : "Repair is switched off under Bills that earn"}>
            <Seg value={v.repairRate} onChange={(x) => set(x === "own" && v.repairRate === "same" && initial.repairRate === "same" ? { repairRate: x, repairEarnPoints: v.earnPoints, repairEarnPer: v.earnPer } : { repairRate: x })} options={[["same", "Same as sales"], ["own", "Own rate"]]} />
            {v.repairRate === "own" && <div className="flex w-full flex-wrap items-center gap-2 sm:pl-[228px]"><NumIn value={v.repairEarnPoints} onChange={(n) => set({ repairEarnPoints: n })} w="!w-20" err={err.repairEarnPoints} /><span className="text-[13px] text-ink-soft">point(s) for every</span><NumIn value={v.repairEarnPer} onChange={(n) => set({ repairEarnPer: n })} unit={sym} err={err.repairEarnPer} /><span className="text-[13px] text-ink-soft">of the repair bill</span></div>}
          </Row>
          <Row label="Count the bill"><Seg value={v.count} onChange={(x) => set({ count: x })} options={[["exc", "Before tax, after discount"], ["inc", "With tax"]]} /></Row>
          <Row label="Earn when" hint="Credit customers wait until they pay"><Seg value={v.when} onChange={(x) => set({ when: x })} options={[["billed", "Bill is made"], ["paid", "Bill is fully paid"]]} /></Row>
          <Row label="Rounding"><Seg value={v.rounding} onChange={(x) => set({ rounding: x })} options={[["whole", "Whole points"], ["2dp", "2 decimals"]]} /></Row>
          <Row label="Smallest bill that earns" hint="0 = any bill"><NumIn value={v.minBill} onChange={(n) => set({ minBill: n })} unit={sym} err={err.minBill} /></Row>
          <Row label="Bills that earn"><div className="flex flex-wrap gap-1.5">{LOYALTY_CHANNELS.map((c) => <Choice key={c} on={v.channels[c]} onClick={() => set({ channels: { ...v.channels, [c]: !v.channels[c] } })}>{CHANNEL_LABEL[c]}</Choice>)}</div></Row>
          <Row label="Who earns" hint="Walk-in never earns"><Seg value={v.who} onChange={(x) => set({ who: x })} options={[["all", "Every named customer"], ["members", "Members only"]]} /></Row>
          <p className="mt-2 rounded-md bg-zebra px-2.5 py-2 text-[12.5px] text-ink-soft">
            Example: a bill of <b className="text-ink">{sym}{example.amt.toFixed(0)}</b> ({v.count === "exc" ? "before tax" : "with tax"}) in a category with no rule earns <b className="text-ink">{fmtPts(example.pts)} points</b>{v.pointValue > 0 && <> (worth {sym}{example.pts.mul(v.pointValue).toFixed(2)})</>}. Category rules below change it for their items.
          </p>
        </div>

        <div className="gbox p-3">
          <h3 className="mb-1 font-semibold">Spending</h3>
          <Row label="1 point is worth"><NumIn value={v.pointValue} onChange={(n) => set({ pointValue: n })} unit={sym} err={err.pointValue} /></Row>
          <Row label="Points needed before they can redeem" hint="Below this they only see their points">
            <NumIn value={v.minRedeem} onChange={(n) => set({ minRedeem: n })} unit="points" err={err.minRedeem} />
            <div className="flex gap-1">{[100, 500, 1000].map((n) => <Choice key={n} on={v.minRedeem === n} onClick={() => set({ minRedeem: n })}>{n.toLocaleString("en-IN")}</Choice>)}</div>
          </Row>
          <Row label="Redeem in steps of" hint="1 = any number of points"><NumIn value={v.redeemStep} onChange={(n) => set({ redeemStep: n })} unit="points" err={err.redeemStep} /></Row>
          <Row label="Most of a bill paid with points"><NumIn value={v.maxSharePct} onChange={(n) => set({ maxSharePct: n })} unit="%" w="!w-20" err={err.maxSharePct} /></Row>
          <Row label="Move points to wallet" hint="Wallet money from points is spent on bills, never paid out as cash">
            <Checkbox label="Allow" checked={v.toWallet} onChange={(e) => set({ toWallet: e.target.checked })} />
            {v.toWallet && <><span className="text-[13px] text-ink-soft">smallest</span><NumIn value={v.minToWallet} onChange={(n) => set({ minToWallet: n })} unit="points" err={err.minToWallet} /></>}
          </Row>
          {v.toWallet && <Row label="Customer can move them in the online store"><Checkbox label="Yes" checked={v.toWalletSelf} onChange={(e) => set({ toWalletSelf: e.target.checked })} /></Row>}
          <Row label="Print points on the bill"><Checkbox label={`"You used 300 points, earned 153 · balance 1,393"`} checked={v.printOnBill} onChange={(e) => set({ printOnBill: e.target.checked })} /></Row>
          <p className="mt-2 text-[12px] text-ink-soft">Paying with points and moving them to the wallet come in the next update; the limits set here will apply to them. Points spent are booked as a Loyalty rewards expense, not a discount (modules/loyalty.md §7a).</p>
        </div>
      </div>

      <div className="gbox">
        <div className="flex items-center gap-2 border-b border-line-soft px-3 py-2">
          <h3 className="font-semibold">Category rules</h3>
          <span className="text-[12.5px] text-ink-soft">Most specific wins: sub-category → category → {earnText(initial, sym)}</span>
          <span className="flex-1" />
          <Button type="button" onClick={() => setRuleOpen({})}>+ Add rule</Button>
        </div>
        {rules.length === 0 ? <p className="px-3 py-4 text-[13px] text-ink-soft">No category rules: every item earns the rate above. Add one to give a category more points, extra points on top, or none (rate 0).</p> : (
          <table className="w-full text-[13.5px]">
            <thead><tr className="bg-zebra text-left text-[12.5px] text-ink-soft"><th className="px-3 py-2 font-medium">Category</th><th className="px-3 py-2 font-medium">Sub-category</th><th className="px-3 py-2 font-medium">Points</th><th className="px-3 py-2 font-medium">Mode</th><th className="px-3 py-2 font-medium">Dates</th><th className="px-3 py-2 font-medium">Status</th><th /></tr></thead>
            <tbody>
              {[...active, ...stopped].map((r) => (
                <tr key={r.id} className={`border-t border-line-soft ${r.isActive ? "" : "text-ink-soft"}`}>
                  <td className="px-3 py-2">{r.category}</td>
                  <td className="px-3 py-2">{r.subCategory ?? <span className="text-ink-soft">All</span>}</td>
                  <td className="px-3 py-2">{Number(r.earnPoints) === 0 ? <>0 <span className="text-ink-soft">— earns nothing</span></> : <>{fmtPts(r.earnPoints)} for every {sym}{fmtPts(r.earnPer)}</>}</td>
                  <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${r.mode === "extra" ? "bg-brand-soft text-accent" : "bg-zebra text-ink-soft"}`}>{r.mode === "extra" ? "Extra" : "Replace"}</span>{r.mode === "extra" && <span className="ml-1 text-ink-soft">on top</span>}</td>
                  <td className="px-3 py-2">{r.validFrom || r.validTo ? `${r.validFrom ?? "…"} – ${r.validTo ?? "…"}` : <span className="text-ink-soft">Always</span>}</td>
                  <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${r.isActive ? "bg-accent text-white" : "bg-zebra text-ink-soft"}`}>{r.isActive ? "Active" : "Stopped"}</span></td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {r.isActive ? <><Button type="button" variant="secondary" onClick={() => setRuleOpen({ replace: r })}>Edit</Button> <Button type="button" variant="ghost" disabled={pending} onClick={() => stop(r)}>Stop</Button></>
                      : <Button type="button" variant="secondary" onClick={() => setRuleOpen({ copy: r })}>Copy</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 flex justify-end gap-2 border-t border-line bg-white px-4 py-2">
        <Button type="button" variant="secondary" onClick={() => { setV(initial); setErr({}); }}>Cancel</Button>
        <Button type="button" hotkey="Ctrl S" disabled={pending} onClick={save}>Save</Button>
      </div>
      {ruleOpen && <RuleModal from={ruleOpen.replace ?? ruleOpen.copy ?? null} replaceId={ruleOpen.replace?.id ?? null} categories={categories} sym={sym} onClose={() => setRuleOpen(null)} onSaved={() => { setRuleOpen(null); router.refresh(); }} />}
    </div>
  );
}

/** Add / edit (= stop and replace) a category rule. */
function RuleModal({ from, replaceId, categories, sym, onClose, onSaved }: { from: LoyaltyRuleRow | null; replaceId: number | null; categories: Cat[]; sym: string; onClose: () => void; onSaved: () => void }) {
  const [catId, setCatId] = useState(from ? String(from.categoryId) : "");
  const [subId, setSubId] = useState(from?.subCategoryId ? String(from.subCategoryId) : "");
  const [pts, setPts] = useState(from ? Number(from.earnPoints) : 2);
  const [per, setPer] = useState(from ? Number(from.earnPer) : 100);
  const [mode, setMode] = useState<"replace" | "extra">(from?.mode ?? "replace");
  const [dated, setDated] = useState(Boolean(from?.validFrom || from?.validTo));
  const [vf, setVf] = useState(from?.validFrom ?? ""), [vt, setVt] = useState(from?.validTo ?? "");
  const [err, setErr] = useState<Err>({});
  const [pending, start] = useTransition();
  const tops = categories.filter((c) => c.parentId == null), subs = categories.filter((c) => catId && c.parentId === Number(catId));
  const save = () => start(async () => {
    const r = await saveLoyaltyRuleAction({ replaceId, categoryId: Number(catId) || 0, subCategoryId: subId ? Number(subId) : null, earnPoints: pts, earnPer: per, mode, validFrom: dated && vf ? vf : null, validTo: dated && vt ? vt : null });
    if (r.ok) { toast(replaceId ? "Rule changed — new bills use it" : "Rule added"); onSaved(); } else { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); }
  });
  return (
    <Modal title={replaceId ? "Change category rule" : "Add category rule"} onClose={onClose}>
      <div className="flex flex-col gap-2.5">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Category" required error={err.categoryId}><Select value={catId} onChange={(e) => { setCatId(e.target.value); setSubId(""); }}><option value="">Pick…</option>{tops.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label="Sub-category" error={err.subCategoryId}><Select value={subId} onChange={(e) => setSubId(e.target.value)} disabled={!subs.length}><option value="">All of it</option>{subs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        </div>
        <Field label="Points" error={err.earnPoints ?? err.earnPer} hint="0 points = this category earns nothing">
          <div className="flex items-center gap-2"><NumIn value={pts} onChange={setPts} w="!w-20" /><span className="text-[13px] text-ink-soft">for every</span><NumIn value={per} onChange={setPer} unit={sym} /></div>
        </Field>
        <Field label="Mode"><Seg value={mode} onChange={setMode} options={[["replace", "Replace the normal rate"], ["extra", "Extra, on top of it"]]} /></Field>
        <Checkbox label="Only between dates (a promotion)" checked={dated} onChange={(e) => setDated(e.target.checked)} />
        {dated && <div className="grid grid-cols-2 gap-2"><Field label="From" error={err.validFrom}><Input type="date" value={vf} onChange={(e) => setVf(e.target.value)} /></Field><Field label="To" error={err.validTo}><Input type="date" value={vt} onChange={(e) => setVt(e.target.value)} /></Field></div>}
        {replaceId && <p className="text-[12px] text-ink-soft">The old rule stops now and this one starts; bills already made keep their points.</p>}
        <div className="flex justify-end gap-2 pt-1"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="button" disabled={pending} onClick={save}>Save rule</Button></div>
      </div>
    </Modal>
  );
}
