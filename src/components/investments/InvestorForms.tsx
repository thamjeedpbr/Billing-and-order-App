"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { createInvestor, investorCandidates, lockInvestorMoney, unlockInvestorMoney, updateInvestor } from "@/lib/services/investor-actions";

type Errors = Record<string, string[]> | undefined;

/** "Add investor": pick a customer, set the default profit share. Opens the new investor's page. */
export function AddInvestorButton() {
  const [open, setOpen] = useState(false);
  return (<>
    <Button type="button" variant="primary" hotkey="F2" data-hotkey="new" onClick={() => setOpen(true)}>Add investor</Button>
    {open && <AddInvestorModal onClose={() => setOpen(false)} />}
  </>);
}

function AddInvestorModal({ onClose }: { onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [q, setQ] = useState(""); const [opts, setOpts] = useState<Array<{ id: number; name: string; mobile: string }>>([]);
  const [pick, setPick] = useState<{ id: number; name: string } | null>(null);
  const [share, setShare] = useState(""); const [note, setNote] = useState(""); const [err, setErr] = useState<Errors>();
  useEffect(() => {
    if (pick) return;
    let on = true;
    const t = setTimeout(() => { investorCandidates(q).then((r) => { if (on) setOpts(r); }).catch(() => {}); }, q ? 250 : 0);
    return () => { on = false; clearTimeout(t); };
  }, [q, pick]);
  const save = () => start(async () => {
    const r = await createInvestor({ contactId: pick?.id ?? 0, defaultSharePct: share, note: note || null });
    if (!r.ok) { setErr(r.error.fieldErrors); return toast(r.error.message, "error"); }
    toast(`${pick?.name} is now an investor`);
    router.push(`/investments/investors/${r.data.id}`);
  });
  return (
    <Modal title="Add investor" onClose={onClose} width="w-[460px]">
      <div className="flex flex-col gap-3">
        <Field label="Customer" required error={err?.contactId} hint="Their money is their customer wallet. Add them as a customer first if they are new.">
          {pick ? (
            <div className="flex h-9 items-center justify-between rounded border border-line px-2 text-[13px]">
              <span className="font-medium">{pick.name}</span>
              <button type="button" className="text-[12px] text-brand hover:underline" onClick={() => { setPick(null); setQ(""); }}>Change</button>
            </div>
          ) : (<>
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or mobile" />
            <ul className="mt-1 max-h-48 overflow-auto rounded border border-line-soft">
              {opts.length ? opts.map((o) => (
                <li key={o.id}><button type="button" onClick={() => setPick(o)} className="flex w-full justify-between px-2 py-1.5 text-left text-[13px] hover:bg-zebra">
                  <span>{o.name}</span><span className="tabular-nums text-ink-soft">{o.mobile}</span>
                </button></li>
              )) : <li className="px-2 py-1.5 text-[12.5px] text-ink-soft">{q ? "No customer matches" : "Type to search"}</li>}
            </ul>
          </>)}
        </Field>
        <Field label="Profit share for the investor, %" required error={err?.defaultSharePct} hint="Their share of the profit their money earns. Each purchase can change it.">
          <Input value={share} onChange={(e) => setShare(e.target.value)} inputMode="decimal" placeholder="e.g. 40" className="!w-32" />
        </Field>
        <Field label="Note" error={err?.note}><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={save} disabled={pending || !pick || share === ""}>{pending ? "Saving…" : "Add investor"}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Edit the profile: default profit share, active / paused, note. */
export function EditInvestorButton({ id, defaultSharePct, status, note }: { id: number; defaultSharePct: string; status: "active" | "paused"; note: string | null }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ share: String(Number(defaultSharePct)), status, note: note ?? "" }); const [err, setErr] = useState<Errors>();
  const save = () => start(async () => {
    const r = await updateInvestor({ id, defaultSharePct: f.share, status: f.status, note: f.note || null });
    if (!r.ok) { setErr(r.error.fieldErrors); return toast(r.error.message, "error"); }
    toast("Investor saved"); setOpen(false); router.refresh();
  });
  return (<>
    <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Edit</Button>
    {open && (
      <Modal title="Edit investor" onClose={() => setOpen(false)} width="w-[420px]">
        <div className="flex flex-col gap-3">
          <Field label="Profit share for the investor, %" required error={err?.defaultSharePct}>
            <Input value={f.share} onChange={(e) => setF({ ...f, share: e.target.value })} inputMode="decimal" className="!w-32" />
          </Field>
          <Field label="Status" hint="A paused investor is not offered for new purchases. Their money and locks stay as they are.">
            <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as "active" | "paused" })}><option value="active">Active</option><option value="paused">Paused</option></Select>
          </Field>
          <Field label="Note" error={err?.note}><Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} rows={2} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" onClick={save} disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
          </div>
        </div>
      </Modal>
    )}
  </>);
}

/**
 * Lock / Unlock: an amount of the wallet kept for investments (not spent on their own bills, not withdrawn), or all
 * of it. `cap` is what can be moved: the free wallet to lock, the locked amount to unlock.
 */
export function LockButtons({ id, free, locked, sym, canLock = true, canUnlock = true }: { id: number; free: string; locked: string; sym: string; canLock?: boolean; canUnlock?: boolean }) {
  const [mode, setMode] = useState<"lock" | "unlock" | null>(null);
  return (<>
    <div className={`mt-3 grid gap-2 ${canLock && canUnlock ? "grid-cols-2" : "grid-cols-1"}`}>
      {canLock && <Button type="button" onClick={() => setMode("lock")} disabled={Number(free) <= 0.005}>Lock money</Button>}
      {canUnlock && <Button type="button" variant="secondary" onClick={() => setMode("unlock")} disabled={Number(locked) <= 0.005}>Unlock</Button>}
    </div>
    {mode && <LockModal id={id} mode={mode} cap={mode === "lock" ? free : locked} sym={sym} onClose={() => setMode(null)} />}
  </>);
}

function LockModal({ id, mode, cap, sym, onClose }: { id: number; mode: "lock" | "unlock"; cap: string; sym: string; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [amount, setAmount] = useState(""); const [note, setNote] = useState(""); const [err, setErr] = useState<Errors>();
  const lock = mode === "lock";
  const save = (all: boolean) => start(async () => {
    const input = { id, amount: all ? null : amount, note: note || null };
    const r = lock ? await lockInvestorMoney(input) : await unlockInvestorMoney(input);
    if (!r.ok) { setErr(r.error.fieldErrors); return toast(r.error.message, "error"); }
    toast(lock ? `Locked ${fmt(r.data.amount, sym)}. ${fmt(r.data.free, sym)} is free to spend.` : `Unlocked ${fmt(r.data.amount, sym)}. ${fmt(r.data.locked, sym)} stays locked.`);
    onClose(); router.refresh();
  });
  return (
    <Modal title={lock ? "Lock money for investments" : "Unlock money"} onClose={onClose} width="w-[420px]">
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">{lock
          ? "Locked money stays in the wallet for investments. It can't be used to pay their own bills or be withdrawn until it is unlocked."
          : "Unlocked money can be spent at the shop or withdrawn again. They don't have to use it."}</p>
        <Field label={`Amount (up to ${fmt(cap, sym)})`} error={err?.amount}>
          <Input autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="!w-40" />
        </Field>
        <Field label="Note" error={err?.note}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="flex justify-between gap-2">
          <Button type="button" variant="secondary" onClick={() => save(true)} disabled={pending}>{lock ? `Lock all ${fmt(cap, sym)}` : `Unlock all ${fmt(cap, sym)}`}</Button>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="button" onClick={() => save(false)} disabled={pending || !amount}>{pending ? "Saving…" : lock ? "Lock" : "Unlock"}</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
