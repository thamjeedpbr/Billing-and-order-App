"use client";
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { transferJobsAction } from "@/app/(app)/repairs/actions";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";

/** Moving repair jobs to another branch (modules/repair.md §Transfer): the ticks on the list, the bar above it and the dialog. */
export type Branch = { id: number; name: string };
type Job = { id: number; jobNo: string; locationId: number };
const jobsText = (n: number) => `${n} job${n === 1 ? "" : "s"}`;

type Ctx = { on: Set<number>; toggle: (id: number) => void; movable: Set<number>; branches: Branch[] };
const TransferContext = createContext<Ctx | null>(null);
/** The branches a job can go to; empty where transfer is not offered. */
export const useTransferBranches = () => useContext(TransferContext)?.branches ?? [];

/** Around the list. `jobs` = those on this page that can move. A job that left the page is no longer ticked. */
export function TransferList({ jobs, branches, children }: { jobs: Job[]; branches: Branch[]; children: ReactNode }) {
  const [ticked, setTicked] = useState<Set<number>>(new Set()); const [sending, setSending] = useState<Job[] | null>(null);
  const picked = jobs.filter((j) => ticked.has(j.id)), on = new Set(picked.map((j) => j.id)), all = jobs.length > 0 && picked.length === jobs.length;
  const toggle = (id: number) => { const next = new Set(on); if (!next.delete(id)) next.add(id); setTicked(next); };
  return (
    <TransferContext.Provider value={{ on, toggle, movable: new Set(jobs.map((j) => j.id)), branches }}>
      {jobs.length > 0 && (
        <div className={`mb-2 flex min-h-[46px] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border px-3 py-1 text-[14px] ${picked.length ? "border-accent bg-brand-soft" : "border-line bg-white"}`}>
          <label className="flex min-h-9 cursor-pointer items-center gap-2 max-sm:min-h-11"><input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && !all; }} onChange={() => setTicked(all ? new Set() : new Set(jobs.map((j) => j.id)))} className="h-4 w-4 accent-accent" />Select all</label>
          {picked.length > 0 && <>
            <span className="font-medium text-accent-2" role="status">{picked.length} selected</span>
            <Button type="button" onClick={() => setSending(picked)} className="ml-auto max-sm:ml-0 max-sm:w-full">Transfer to another branch</Button>
          </>}
        </div>
      )}
      {children}
      {sending && <TransferDialog jobs={sending} branches={branches} onClose={() => setSending(null)} onDone={() => setTicked(new Set())} />}
    </TransferContext.Provider>
  );
}

/** One job's tick. Closed and refurbish jobs stay where they are. */
export function TransferTick({ id, jobNo, className = "" }: { id: number; jobNo: string; className?: string }) {
  const c = useContext(TransferContext);
  if (!c?.branches.length) return null;
  const can = c.movable.has(id);
  return (
    <label className={`flex items-center justify-center ${can ? "cursor-pointer" : "cursor-not-allowed"} ${className}`} title={can ? undefined : "Delivered, cancelled and refurbish jobs can't be moved"}>
      <input type="checkbox" aria-label={`Select ${jobNo}`} checked={c.on.has(id)} disabled={!can} onChange={() => c.toggle(id)} className="h-4 w-4 accent-accent disabled:opacity-40" />
    </label>
  );
}

export function TransferDialog({ jobs, branches, onClose, onDone }: { jobs: Job[]; branches: Branch[]; onClose: () => void; /** true = it opened another page, so this one need not refresh */ onDone?: (r: { mine: boolean }) => boolean | void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  // all from one branch: that one is not offered
  const here = new Set(jobs.map((j) => j.locationId)), choices = here.size === 1 ? branches.filter((b) => !here.has(b.id)) : branches;
  const [to, setTo] = useState(choices.length === 1 ? String(choices[0]!.id) : ""); const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [left, setLeft] = useState<{ moved: number; to: string; skipped: Array<{ id: number; jobNo: string; reason: string }> } | null>(null);
  const [title] = useState(jobs.length === 1 ? `Transfer ${jobs[0]!.jobNo}` : `Transfer ${jobsText(jobs.length)}`);
  const save = () => start(async () => {
    setErr(null);
    const r = await transferJobsAction({ jobIds: jobs.map((j) => j.id), toLocationId: to, note });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`${jobsText(r.data.moved.length)} transferred to ${r.data.to}`);
    if (r.data.skipped.length) { setLeft({ moved: r.data.moved.length, to: r.data.to, skipped: r.data.skipped }); router.refresh(); return; } // stays open: say which stayed and why
    onClose();
    if (!onDone?.({ mine: r.data.mine })) router.refresh();
  });
  if (left) return (
    <Modal title={title} onClose={() => { onClose(); onDone?.({ mine: true }); }}>
      <div className="flex flex-col gap-3 text-[14px]">
        <p>{jobsText(left.moved)} transferred to {left.to}. {left.skipped.length === 1 ? "This one stayed:" : "These stayed:"}</p>
        <ul className="flex max-h-60 flex-col gap-1 overflow-auto">{left.skipped.map((x) => <li key={x.id}><b>{x.jobNo}</b>: {x.reason}</li>)}</ul>
        <div className="flex justify-end"><Button type="button" onClick={() => { onClose(); onDone?.({ mine: true }); }}>Close</Button></div>
      </div>
    </Modal>
  );
  return (
    <Modal title={title} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); if (to) save(); }}>
        <Field label="To branch" required><Select value={to} onChange={(e) => setTo(e.target.value)} required autoFocus><option value="">Pick a branch</option>{choices.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
        <p className="text-[12.5px] text-ink-soft">The job number, customer, photos and advance stay as they are. Parts will come from the new branch&apos;s stock. The technician is cleared if they don&apos;t work there.</p>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending || !to}>{pending ? "Transferring…" : "Transfer"}</Button></div>
      </form>
    </Modal>
  );
}
