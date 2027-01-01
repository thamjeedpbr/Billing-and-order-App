"use client";
import { pointsPart } from "@/lib/loyalty-config";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { RepairJobView } from "@/lib/services/repair";
import { WARRANTY_CHOICES, warrantyDaysText, warrantyStateText } from "@/lib/services/repair-settings";
import { changeStatusAction, claimWarrantyAction, editWarrantyAction, removeClaimAction, refundJobAction } from "@/app/(app)/repairs/actions";
import { Alert, Button, Card, Choice, Field, Input, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { Attachments } from "@/components/shared/Attachments";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { AccountPick } from "@/components/payments/AccountPick";
import { displayTimeZone, fmtDate, fmtDateTime } from "@/lib/format";

/** Repair round 2 (modules/repair.md §Warranty): the warranty step at Deliver, Change warranty, the status dialog, refunds and the payment list. */

/** The shop's day now, YYYY-MM-DD. */
export const shopToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: displayTimeZone() }).format(new Date());
const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export type WarrantyValue = { days: number | null; until: string; note: string };
export const warrantyStart = (defaultDays: number): WarrantyValue => ({ days: defaultDays, until: "", note: "" });
/** What Deliver sends: an explicit last day, or a number of days (0 = no warranty). */
export const warrantyPayload = (w: WarrantyValue) => ({ warrantyUntil: w.until || null, warrantyDays: w.until ? null : (w.days ?? 0), warrantyNote: w.days === 0 && !w.until ? null : w.note.trim() || null });

/** Chips (No warranty / 1 week … 1 year), or a date; then what it covers, from the saved terms or typed. */
export function WarrantyFields({ value, onChange, terms, defaultDays, from }: { value: WarrantyValue; onChange: (v: WarrantyValue) => void; terms: string[]; defaultDays: number; from?: string }) {
  const start = from || shopToday();
  const chips: Array<readonly [number, string]> = WARRANTY_CHOICES.some(([d]) => d === defaultDays) ? [...WARRANTY_CHOICES] : [...WARRANTY_CHOICES, [defaultDays, warrantyDaysText(defaultDays)] as const];
  const none = !value.until && value.days === 0;
  const till = value.until || (value.days ? addDays(start, value.days) : "");
  const toggleTerm = (t: string) => {
    const has = value.note.split("\n").map((x) => x.trim()).includes(t);
    onChange({ ...value, note: has ? value.note.split("\n").filter((x) => x.trim() !== t).join("\n") : [value.note.trim(), t].filter(Boolean).join("\n") });
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between"><span className="text-[13.5px] font-medium text-ink-soft">Repair warranty</span>{till && <span className="text-[12.5px] text-ink-soft">till <b className="text-ink">{fmtDate(till)}</b></span>}</div>
      <div className="flex flex-wrap gap-1.5">
        {chips.map(([d, label]) => <Choice key={d} on={!value.until && value.days === d} onClick={() => onChange({ ...value, days: d, until: "" })}>{label}</Choice>)}
        <Input type="date" min={start} value={value.until} onChange={(e) => onChange({ ...value, until: e.target.value })} className="!h-[38px] !w-[150px]" aria-label="Warranty till (pick a date)" title="Or pick the last day" />
      </div>
      {!none && <>
        {terms.length > 0 && <div className="flex flex-wrap gap-1">{terms.map((t) => <button key={t} type="button" onClick={() => toggleTerm(t)}
          className={`rounded-md border px-2 py-0.5 text-[12.5px] ${value.note.split("\n").map((x) => x.trim()).includes(t) ? "border-accent bg-brand-soft text-accent-2" : "border-line text-ink-soft hover:bg-zebra"}`}>{t}</button>)}</div>}
        <Textarea rows={2} value={value.note} onChange={(e) => onChange({ ...value, note: e.target.value })} placeholder="What the warranty covers (optional)" aria-label="Warranty note" />
      </>}
    </div>
  );
}

/** Deliver extras: was it fixed, handed back earlier (repair.backdate), what to print. */
export type DeliverExtrasValue = { resolved: boolean; at: string; print: "receipt" | "bill" | "none" };
export function DeliverExtras({ value, onChange, canBackdate, hasBill, printOnly = false }: { value: DeliverExtrasValue; onChange: (v: DeliverExtrasValue) => void; canBackdate: boolean; hasBill: boolean; printOnly?: boolean }) {
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-2">
      {!printOnly && <div className="grid grid-cols-2 gap-1.5"><Choice on={value.resolved} onClick={() => onChange({ ...value, resolved: true })}>Issue fixed</Choice><Choice on={!value.resolved} onClick={() => onChange({ ...value, resolved: false })}>Not fixed — follow up</Choice></div>}
      {canBackdate && !printOnly && <Field label="Handed back earlier?" hint="Leave empty for now"><Input type="datetime-local" value={value.at} max={new Date().toISOString().slice(0, 16)} onChange={(e) => onChange({ ...value, at: e.target.value })} /></Field>}
      <div className="flex flex-wrap items-center gap-1.5 text-[13px]"><span className="text-ink-soft">Print</span>
        <Choice on={value.print === "receipt"} onClick={() => onChange({ ...value, print: "receipt" })}>Receipt with warranty</Choice>
        {hasBill && <Choice on={value.print === "bill"} onClick={() => onChange({ ...value, print: "bill" })}>Bill</Choice>}
        <Choice on={value.print === "none"} onClick={() => onChange({ ...value, print: "none" })}>Nothing</Choice>
      </div>
    </div>
  );
}

/** Step one of Deliver: the warranty and the extras. */
export function WarrantyStepModal({ title, terms, defaultDays, canBackdate, hasBill, confirmLabel, busy, error, onClose, onNext, printOnly }: {
  title: string; printOnly?: boolean; terms: string[]; defaultDays: number; canBackdate: boolean; hasBill: boolean; confirmLabel: string; busy?: boolean; error?: string | null; onClose: () => void;
  onNext: (w: WarrantyValue, x: DeliverExtrasValue) => void;
}) {
  const [w, setW] = useState(warrantyStart(defaultDays));
  const [x, setX] = useState<DeliverExtrasValue>({ resolved: true, at: "", print: "receipt" });
  return (
    <Modal title={title} onClose={onClose} width="w-[560px]">
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); onNext(w, x); }}>
        <WarrantyFields value={w} onChange={setW} terms={terms} defaultDays={defaultDays} from={x.at ? x.at.slice(0, 10) : undefined} />
        <DeliverExtras value={x} onChange={setX} canBackdate={canBackdate} hasBill={hasBill} printOnly={printOnly} />
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant="money" disabled={busy} autoFocus>{busy ? "Saving…" : confirmLabel}</Button></div>
      </form>
    </Modal>
  );
}

/** Change the warranty of a delivered job (repair.edit_warranty): the last day, the note, each part's last day. */
export function ChangeWarrantyModal({ v, terms, onClose }: { v: RepairJobView; terms: string[]; onClose: () => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const [until, setUntil] = useState(job.warrantyUntil ?? ""); const [note, setNote] = useState(job.warrantyNote ?? "");
  const parts = v.lines.filter((l) => l.kind !== "labour" && (l.warrantyDays != null || l.warrantyUntil));
  const [pu, setPu] = useState<Record<number, string>>(Object.fromEntries(parts.map((l) => [l.lineId, l.warrantyUntil ?? ""])));
  const from = job.deliveredAt ? new Intl.DateTimeFormat("en-CA", { timeZone: displayTimeZone() }).format(new Date(job.deliveredAt)) : shopToday();
  const save = () => start(async () => {
    setErr(null);
    const r = await editWarrantyAction({ jobId: job.id, warrantyUntil: until || null, warrantyNote: note || null, parts: parts.map((l) => ({ lineId: l.lineId, warrantyUntil: pu[l.lineId] || null })) });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.changed ? "Warranty changed" : "Nothing changed"); onClose(); router.refresh();
  });
  return (
    <Modal title={`Warranty — ${job.jobNo}`} onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-3 text-[14px]">
        <div className="flex flex-wrap gap-1.5">
          <Choice on={!until} onClick={() => setUntil("")}>No warranty</Choice>
          {WARRANTY_CHOICES.filter(([d]) => d > 0).map(([d, label]) => <Choice key={d} on={until === addDays(from, d)} onClick={() => setUntil(addDays(from, d))}>{label}</Choice>)}
        </div>
        <Field label="Warranty till" hint={`Delivered on ${fmtDate(from)}`}><Input type="date" min={from} value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        {terms.length > 0 && <div className="flex flex-wrap gap-1">{terms.map((t) => <button key={t} type="button" onClick={() => setNote([note.trim(), t].filter(Boolean).join("\n"))} className="rounded-md border border-line px-2 py-0.5 text-[12.5px] text-ink-soft hover:bg-zebra">+ {t}</button>)}</div>}
        <Field label="What it covers"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {parts.length > 0 && <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2">
          <span className="text-[13.5px] font-medium text-ink-soft">Part warranties</span>
          {parts.map((l) => <div key={l.lineId} className="grid grid-cols-[1fr_160px] items-center gap-2"><span className="min-w-0 truncate">{l.name}</span>
            <Input type="date" min={from} value={pu[l.lineId] ?? ""} onChange={(e) => setPu({ ...pu, [l.lineId]: e.target.value })} className="!h-[32px]" aria-label={`${l.name} warranty till`} /></div>)}
        </div>}
        <p className="text-[12.5px] text-ink-soft">The change is written to the audit log and the job&apos;s timeline.</p>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending} onClick={save}>{pending ? "Saving…" : "Save warranty"}</Button></div>
      </div>
    </Modal>
  );
}

/** "Warranty claimed once, on 12 Dec 2026" / "Warranty claimed 3 times, last on 12 Dec 2026". */
export const claimedText = (claims: RepairJobView["claims"]) => claims.length > 1 ? `Warranty claimed ${claims.length} times, last on ${fmtDate(claims[0]!.claimedOn)}` : `Warranty claimed once, on ${fmtDate(claims[0]!.claimedOn)}`;

/** The customer claims the warranty: the date, what is wrong, and whether it was fixed now or the item stays (a new warranty job). */
export function ClaimWarrantyModal({ v, canBackdate, onClose }: { v: RepairJobView; canBackdate: boolean; onClose: () => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const today = shopToday();
  const [on, setOn] = useState(today); const [problem, setProblem] = useState(""); const [done, setDone] = useState(""); const [keep, setKeep] = useState(false);
  const from = job.deliveredAt ? new Intl.DateTimeFormat("en-CA", { timeZone: displayTimeZone() }).format(new Date(job.deliveredAt)) : undefined;
  const save = () => start(async () => {
    setErr(null);
    const r = await claimWarrantyAction({ jobId: job.id, claimedOn: on || null, problem, workDone: keep ? null : done || null, newJob: keep });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.newJob ? `Warranty claimed. Job ${r.data.newJob.jobNo} made` : "Warranty claim saved"); onClose();
    if (r.data.newJob) router.push(`/repairs/${r.data.newJob.id}`); else router.refresh();
  });
  return (
    <Modal title={`Claim warranty — ${job.jobNo}`} onClose={onClose} width="w-[560px]">
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Alert tone={v.claims.length ? "info" : "success"}>{job.warrantyUntil ? `${warrantyStateText(job.warrantyUntil, today)}. ` : ""}{v.claims.length ? `${claimedText(v.claims)}.` : "Not claimed before."}</Alert>
        <Field label="Claimed on"><Input type="date" min={from} max={today} value={on} disabled={!canBackdate} onChange={(e) => setOn(e.target.value)} /></Field>
        <Field label="What is wrong now" required><Textarea rows={2} value={problem} onChange={(e) => setProblem(e.target.value)} placeholder="What the customer says" autoFocus /></Field>
        <div className="grid grid-cols-2 gap-1.5"><Choice on={!keep} onClick={() => setKeep(false)}>Fixed now</Choice><Choice on={keep} onClick={() => setKeep(true)}>Keep it for repair</Choice></div>
        {keep ? <p className="text-[13px] text-ink-soft">A new warranty job is made and linked to {job.jobNo}. Choose this when parts are changed: the old part can be taken back there.</p>
          : <Field label="What was done"><Textarea rows={2} value={done} onChange={(e) => setDone(e.target.value)} placeholder="Connector cleaned and tested (optional)" /></Field>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending || !problem.trim()}>{pending ? "Saving…" : keep ? "Save and make the job" : "Save claim"}</Button></div>
      </form>
    </Modal>
  );
}

function RemoveClaimModal({ claim, onClose }: { claim: RepairJobView["claims"][number]; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition(); const [reason, setReason] = useState(""); const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await removeClaimAction({ jobId: claim.jobId, claimId: claim.id!, reason });
    if (!r.ok) { setErr(r.error.message); return; }
    toast("Claim removed"); onClose(); router.refresh();
  });
  return (
    <Modal title={`Remove the claim of ${fmtDate(claim.claimedOn)}`} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Entered by mistake" autoFocus /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant="danger" disabled={pending || reason.trim().length < 2}>{pending ? "Removing…" : "Remove claim"}</Button></div>
      </form>
    </Modal>
  );
}

/** Every time the warranty was claimed on this item, newest first: when, what was wrong, what was done or the job made. */
function ClaimHistory({ v, canRemove, labels }: { v: RepairJobView; canRemove: boolean; labels: Record<string, string> }) {
  const [removing, setRemoving] = useState<RepairJobView["claims"][number] | null>(null);
  return (<>
    <ol className="flex flex-col gap-2 text-[13px]">
      {v.claims.map((c, i) => (
        <li key={c.id ?? `j${c.newJob?.id}`} className="border-l-2 border-line pl-2.5">
          <div className="flex items-baseline gap-2"><b>{fmtDate(c.claimedOn)}</b><span className="text-ink-soft">claim {v.claims.length - i}</span><span className="flex-1" />
            {canRemove && c.id != null && !c.newJob && <button type="button" onClick={() => setRemoving(c)} className="text-[12.5px] text-ink-soft hover:text-stop hover:underline">Remove</button>}</div>
          <div className="whitespace-pre-line break-words">{c.problem}</div>
          {c.workDone && <div className="whitespace-pre-line break-words text-ink-soft">Done: {c.workDone}</div>}
          {c.newJob && c.newJob.id !== v.job.id && <div>Kept for repair: <Link href={`/repairs/${c.newJob.id}`} className="font-semibold text-accent hover:underline">{c.newJob.jobNo}</Link> <span className="text-ink-soft">({labels[c.newJob.status] ?? c.newJob.status})</span></div>}
          {c.newJob?.id === v.job.id && <div className="text-ink-soft">This job</div>}
          <div className="text-[12.5px] text-ink-soft">{c.jobId !== v.job.id && <>Warranty of <Link href={`/repairs/${c.jobId}`} className="text-accent hover:underline">{c.jobNo}</Link>{c.user ? " · " : ""}</>}{c.user}</div>
        </li>
      ))}
    </ol>
    {removing && <RemoveClaimModal claim={removing} onClose={() => setRemoving(null)} />}
  </>);
}

/** The warranty box: on a delivered job from, till, days left, cover and Claim warranty; on every job of the item, its claims. */
export function WarrantyBox({ v, terms, canEdit, canPrint, canClaim, canBackdate, labels }: { v: RepairJobView; terms: string[]; canEdit: boolean; canPrint: boolean; canClaim: boolean; canBackdate: boolean; labels: Record<string, string> }) {
  const { job } = v; const [editing, setEditing] = useState(false); const [claiming, setClaiming] = useState(false);
  if (job.isInternal) return null;
  if (job.status !== "delivered") return !v.claims.length ? null : (
    <Card className="flex flex-col gap-2 text-[14px]"><h2 className="text-[15px] font-semibold">Warranty claims ({v.claims.length})</h2><ClaimHistory v={v} canRemove={canEdit} labels={labels} /></Card>
  );
  const today = shopToday();
  const parts = v.lines.filter((l) => l.warrantyUntil);
  const live = !!job.warrantyUntil && job.warrantyUntil >= today;
  const covered = live || parts.some((l) => l.warrantyUntil! >= today);
  return (
    <Card className="flex flex-col gap-1.5 text-[14px]">
      <div className="flex items-center gap-2"><h2 className="text-[15px] font-semibold">Warranty</h2><span className="flex-1" />
        {canPrint && <Button variant="ghost" className="!h-7" onClick={() => window.open(`/repairs/${job.id}/receipt`, "_blank", "noopener")}>Receipt</Button>}
        {canEdit && <Button variant="ghost" className="!h-7" onClick={() => setEditing(true)}>Change</Button>}
      </div>
      {job.warrantyUntil ? <>
        <div className={`font-semibold ${live ? "text-accent-2" : "text-ink-soft"}`}>{warrantyStateText(job.warrantyUntil, today)}</div>
        <div className="text-[13px] text-ink-soft">{job.deliveredAt ? `${fmtDate(job.deliveredAt, displayTimeZone())} → ` : ""}{fmtDate(job.warrantyUntil)}</div>
      </> : <div className="text-ink-soft">No repair warranty</div>}
      {job.warrantyNote && <div className="whitespace-pre-line text-[13px]">{job.warrantyNote}</div>}
      {parts.length > 0 && <div className="mt-1 border-t border-line-soft pt-1.5 text-[13px]">{parts.map((l) => <div key={l.lineId} className="flex justify-between gap-2"><span className="min-w-0 truncate">{l.name}</span><span className={l.warrantyUntil! >= today ? "" : "text-ink-soft"}>till {fmtDate(l.warrantyUntil)}</span></div>)}</div>}
      {(v.claims.length > 0 || covered) && <div className="mt-1 flex flex-col gap-2 border-t border-line-soft pt-2">
        <div className="text-[13px] font-semibold">{v.claims.length ? claimedText(v.claims) : <span className="font-normal text-ink-soft">Warranty not claimed yet</span>}</div>
        {v.claims.length > 0 && <ClaimHistory v={v} canRemove={canEdit} labels={labels} />}
        {covered && canClaim && <Button variant="secondary" onClick={() => setClaiming(true)}>Claim warranty</Button>}
      </div>}
      {claiming && <ClaimWarrantyModal v={v} canBackdate={canBackdate} onClose={() => setClaiming(false)} />}
      {editing && <ChangeWarrantyModal v={v} terms={terms} onClose={() => setEditing(false)} />}
    </Card>
  );
}

/** Change status: a note, photos, and at Ready the real time (repair.backdate) and whether the fault is fixed. Enter confirms. */
export function StatusModal({ v, to, label, canBackdate, canPhoto, canSay = false, canPrint = false, onClose, onDone }: { v: RepairJobView | { job: { id: number; jobNo: string } }; to: string; label: string; canBackdate: boolean; canPhoto: boolean; onClose: () => void; /** offer "Save & WhatsApp" */ canSay?: boolean; /** offer "Save & print card" */ canPrint?: boolean; onDone?: (then?: "whatsapp" | "card") => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState(""); const [at, setAt] = useState(""); const [resolved, setResolved] = useState(true);
  const ready = to === "ready";
  const save = (then?: "whatsapp" | "card") => start(async () => {
    setErr(null);
    const r = await changeStatusAction({ jobId: job.id, to: to as never, note: note.trim() || null, at: ready && at ? at : null, ...(ready ? { resolved } : {}) });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`Now: ${label}`);
    if (then === "card") window.open(`/repairs/${job.id}/card`, "_blank", "noopener");
    onClose(); onDone?.(then); router.refresh();
  });
  return (
    <Modal title={`${job.jobNo} → ${label}`} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {ready && <div className="grid grid-cols-2 gap-1.5"><Choice on={resolved} onClick={() => setResolved(true)}>Issue fixed</Choice><Choice on={!resolved} onClick={() => setResolved(false)}>Not fixed</Choice></div>}
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done / why" /></Field>
        {ready && canBackdate && <Field label="Ready earlier?" hint="Leave empty for now"><Input type="datetime-local" value={at} max={new Date().toISOString().slice(0, 16)} onChange={(e) => setAt(e.target.value)} /></Field>}
        {canPhoto && <Attachments entity="repair_job" entityId={job.id} initial={[]} kinds={ready ? ["after", "photo"] : ["photo", "before", "after"]} title="Add photos" compact />}
        {err && <Alert>{err}</Alert>}
        <div className="flex flex-wrap justify-end gap-2 max-sm:grid max-sm:grid-cols-2">
          <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
          {canPrint && <Button type="button" variant="secondary" disabled={pending} onClick={() => save("card")}>Save &amp; print card</Button>}
          {canSay && <Button type="button" variant="secondary" disabled={pending} onClick={() => save("whatsapp")}>Save &amp; WhatsApp</Button>}
          <Button type="submit" disabled={pending} autoFocus>{pending ? "Saving…" : label}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Give money back: capped at what may go back (the advance before delivery, the bill after). */
export function RefundModal({ v, sym, methods, accounts = [], onClose }: { v: RepairJobView; sym: string; methods: PaymentMethodOption[]; accounts?: PaymentAccountOption[]; onClose: () => void }) {
  const { job, money } = v; const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const max = Number(money.refundable);
  const cash = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [amount, setAmount] = useState(max > 0 ? max.toFixed(2) : ""); const [methodId, setMethodId] = useState(String(cash[0]?.id ?? "")); const [accountId, setAccountId] = useState<number | null>(null); const [note, setNote] = useState("");
  const final = v.bill?.status === "final";
  // a bill partly paid with points: the same share of a refund goes back as points
  const spent = final ? v.loyalty?.spent : null;
  const asPoints = spent && Number(amount) > 0 ? pointsPart(amount, spent.held, spent.worth).toNumber() : 0;
  const cashBack = Math.max(Number(amount || 0) - asPoints, 0);
  const save = () => start(async () => {
    setErr(null);
    const r = await refundJobAction({ jobId: job.id, amount, paymentMethodId: methodId, accountId, note: note || null });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.creditNote ? `Refunded — credit note ${r.data.creditNote.docNo}${Number(r.data.asPoints) > 0 ? `, ${fmt(r.data.asPoints, sym)} of it as points` : ""}` : "Refunded"); onClose(); router.refresh();
  });
  return (
    <Modal title={`Refund — ${job.jobNo}`} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <p className="text-[13px] text-ink-soft">{final ? "Comes off the bill as a credit note and is paid out now." : "Given back from the advance."} Up to <b className="text-ink">{fmt(max, sym)}</b>.</p>
        <Field label="Amount" required><Input type="number" min="0" max={max} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        {asPoints > 0.004 && <p className="rounded-lg bg-zebra px-3 py-2 text-[13px]">Part of the bill was paid with points: <b>{fmt(asPoints, sym)}</b> goes back as points and <b>{fmt(cashBack, sym)}</b> as money.</p>}
        {cashBack > 0.004 && <><Field label="Paid back by"><div className="flex flex-wrap gap-1.5">{cash.map((m) => <Choice key={m.id} on={String(m.id) === methodId} onClick={() => setMethodId(String(m.id))}>{m.name}</Choice>)}</div></Field>
        <AccountPick methods={cash} accounts={accounts} methodId={Number(methodId) || null} value={accountId} onChange={setAccountId} label="From account" /></>}
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why" /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant="danger" disabled={pending || !(Number(amount) > 0) || Number(amount) > max + 0.005 || !methodId}>{pending ? "Saving…" : `Refund ${fmt(Number(amount || 0), sym)}`}</Button></div>
      </form>
    </Modal>
  );
}

/** Payment history on the job: date, amount, method, who, note. */
export function PaymentHistory({ v, sym, action }: { v: RepairJobView; sym: string; /** what can be done with one payment (Fix) */ action?: (paymentId: number) => React.ReactNode }) {
  if (!v.payments.length) return null;
  const tz = displayTimeZone();
  const KIND = { advance: "Advance", payment: "Paid", refund: "Refund" } as const;
  return (
    <div className="mt-1 border-t border-line-soft pt-1.5">
      <div className="mb-1 text-[12.5px] font-medium text-ink-soft">Payments</div>
      <ul className="flex flex-col gap-1 text-[12.5px]">
        {v.payments.map((p) => (
          <li key={`${p.kind}${p.id}`} className="flex flex-col">
            <div className="flex justify-between gap-2"><span>{KIND[p.kind]} · {p.method}</span><span className={`tabular-nums font-semibold ${p.kind === "refund" ? "text-stop" : ""}`}>{p.kind === "refund" ? "− " : ""}{fmt(p.amount, sym)}</span></div>
            <div className="text-ink-soft">{fmtDateTime(p.at, tz)}{p.user ? ` · ${p.user}` : ""}{p.referenceNo ? ` · ${p.referenceNo}` : ""}{p.note ? ` · ${p.note}` : ""}{p.kind !== "refund" && action?.(p.id)}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}
