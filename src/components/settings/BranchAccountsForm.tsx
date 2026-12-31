"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { addBranchAccount, saveBranchAccounts } from "@/app/(app)/settings/branch-accounts/actions";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/lib/payments/account-fit";
import { branchRule, isOwn, type BranchAccounts } from "@/lib/payments/branch-accounts";

type Account = PaymentAccountOption & { upiId?: string | null };
type Branch = { id: number; name: string; setup: BranchAccounts | null };
/** One branch as it stands on the screen: "" = the master's account. */
type Draft = { own: boolean; rows: Record<number, { on: boolean; accountId: string }> };
type NewFor = { methodId: number | null };

const where = (a: Account | undefined) => (a ? `${a.name}${a.upiId ? ` (${a.upiId})` : ""}` : "no account set");

export function BranchAccountsForm({ branches, methods, accounts: loaded, canAdd }: { branches: Branch[]; methods: PaymentMethodOption[]; accounts: Account[]; canAdd: boolean }) {
  const router = useRouter();
  const [added, setAdded] = useState<Account[]>([]);
  const accounts = [...loaded, ...added.filter((a) => !loaded.some((x) => x.id === a.id))];
  const [tab, setTab] = useState<"one" | "all">("one");
  const [branchId, setBranchId] = useState(branches[0]!.id);
  const branch = branches.find((b) => b.id === branchId) ?? branches[0]!;
  const saved = (b: Branch): Draft => ({ own: isOwn(b.setup), rows: Object.fromEntries(methods.map((m) => {
    const r = b.setup?.methods?.find((x) => Number(x.methodId) === m.id);
    return [m.id, { on: !r?.off, accountId: r?.accountId ? String(r.accountId) : "" }];
  })) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const cur = draft ?? saved(branch);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved(branch));
  const [adding, setAdding] = useState<NewFor | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const byId = (id: number | null | undefined) => accounts.find((a) => a.id === Number(id));
  const state = (b: Branch) => (!isOwn(b.setup) ? "Master accounts" : b.setup!.methods?.some((m) => m.accountId && !m.off) ? "Its own accounts" : "Its own choice of methods");
  const none = cur.own && !methods.some((m) => m.kind !== "credit" && cur.rows[m.id]!.on);
  const clear = () => { setDraft(null); setErrors({}); setMessage(null); };
  const go = (id: number, to: "one" | "all" = "one") => {
    if ((id !== branch.id || to !== tab) && dirty && !window.confirm(`The changes to ${branch.name} are not saved. Leave them?`)) return;
    clear(); setBranchId(id); setTab(to);
  };
  const setRow = (id: number, p: Partial<Draft["rows"][number]>) => setDraft({ ...cur, rows: { ...cur.rows, [id]: { ...cur.rows[id]!, ...p } } });

  function save(e: React.FormEvent) {
    e.preventDefault(); setErrors({}); setMessage(null);
    start(async () => {
      const r = await saveBranchAccounts({ locationId: branch.id, own: cur.own, methods: methods.filter((m) => m.kind !== "credit").map((m) => ({ methodId: m.id, accountId: Number(cur.rows[m.id]!.accountId) || null, off: !cur.rows[m.id]!.on })) });
      if (r.ok) { toast(`${branch.name} saved`); router.refresh(); }
      else { setErrors(r.error.fieldErrors ?? {}); setMessage(r.error.message); }
    });
  }

  const tick = (m: PaymentMethodOption) => <input type="checkbox" className="h-[18px] w-[18px] accent-[var(--accent)]" checked={m.kind === "credit" || cur.rows[m.id]!.on} disabled={m.kind === "credit"} onChange={(e) => setRow(m.id, { on: e.target.checked })} aria-label={`Use ${m.name} in ${branch.name}`} />;
  const into = (m: PaymentMethodOption) => {
    if (m.kind === "credit") return <span className="text-[12.5px] text-ink-soft">No account. It stays on the customer&apos;s balance.</span>;
    const row = cur.rows[m.id]!, err = errors[`method.${m.id}`]?.[0];
    if (!cur.own) return <span>{where(byId(m.defaultAccountId))}</span>;
    const open = accounts.filter((a) => a.locationId == null || Number(a.locationId) === branch.id);
    const fits = getAccountsForMethod(m, open);
    const list = [...(fits.length ? fits : open)];
    const picked = byId(Number(row.accountId)); if (picked && !list.some((a) => a.id === picked.id)) list.push(picked);
    const mine = list.filter((a) => Number(a.locationId) === branch.id), shared = list.filter((a) => a.locationId == null && (a.id !== m.defaultAccountId || String(a.id) === row.accountId));
    const opts = (xs: Account[]) => xs.map((a) => <option key={a.id} value={a.id}>{where(a)}</option>);
    return (<>
      <Select value={row.accountId} disabled={!row.on} aria-label={`Account for ${m.name}`} aria-invalid={!!err} onChange={(e) => (e.target.value === "new" ? setAdding({ methodId: m.id }) : setRow(m.id, { accountId: e.target.value }))}>
        <option value="">Master: {where(byId(m.defaultAccountId))}</option>
        {mine.length > 0 && <optgroup label={`${branch.name} accounts`}>{opts(mine)}</optgroup>}
        {shared.length > 0 && <optgroup label="Shared accounts">{opts(shared)}</optgroup>}
        {canAdd && <option value="new">+ New account for {branch.name}</option>}
      </Select>
      {err && <span className="mt-1 block text-[12px] text-stop">{err}</span>}
    </>);
  };
  const cell = (b: Branch, m: PaymentMethodOption) => {
    const r = branchRule(b.setup, m.id);
    if (m.kind === "credit") return <>Used</>;
    if (r?.off) return <span className="text-ink-soft">Not used</span>;
    return <>{byId(r?.accountId ?? m.defaultAccountId)?.name ?? "No account set"}{!r?.accountId && <span className="block text-[12px] text-ink-soft">Master</span>}</>;
  };
  const tabBtn = (v: "one" | "all", label: string) => <button type="button" aria-pressed={tab === v} onClick={() => go(branch.id, v)} className={`h-9 flex-1 rounded-lg border px-3 text-[14px] font-medium sm:flex-none ${tab === v ? "border-accent bg-brand-soft text-accent-2" : "border-line bg-white"}`}>{label}</button>;
  const choice = (own: boolean, label: string, hint: string) => (
    <label className={`flex flex-1 cursor-pointer items-start gap-2.5 rounded-lg border p-3 ${cur.own === own ? "border-accent bg-brand-soft" : "border-line"}`}>
      <input type="radio" name="own" checked={cur.own === own} onChange={() => setDraft({ ...cur, own })} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
      <span className="font-medium">{label}<span className="block text-[12.5px] font-normal text-ink-soft">{hint}</span></span>
    </label>);

  return (<>
    {branches.length > 1 && <div className="mb-3 flex gap-2">{tabBtn("one", "Set up a branch")}{tabBtn("all", "All branches")}</div>}
    {tab === "all" ? (
      <div className="overflow-auto rounded-[10px] border border-line bg-white">
        <table className="dt">
          <thead><tr><th>Branch</th>{methods.map((m) => <th key={m.id}>{m.name}</th>)}<th /></tr></thead>
          <tbody>{branches.map((b) => (
            <tr key={b.id}>
              <td className="font-medium">{b.name}<span className="block text-[12px] font-normal text-ink-soft">{state(b)}</span></td>
              {methods.map((m) => <td key={m.id}>{cell(b, m)}</td>)}
              <td className="text-right"><button type="button" className="font-medium text-accent-2 hover:underline max-sm:min-h-11" onClick={() => go(b.id)}>Change</button></td>
            </tr>))}
          </tbody>
        </table>
      </div>
    ) : (
      <div className={branches.length > 1 ? "grid items-start gap-4 sm:grid-cols-[220px_1fr]" : ""}>
        {branches.length > 1 && <>
          <Select value={branch.id} onChange={(e) => go(Number(e.target.value))} aria-label="Branch" className="sm:hidden">{branches.map((b) => <option key={b.id} value={b.id}>{b.name}: {state(b)}</option>)}</Select>
          <div className="overflow-hidden rounded-[10px] border border-line bg-white max-sm:hidden">{branches.map((b) => (
            <button key={b.id} type="button" aria-current={b.id === branch.id} onClick={() => go(b.id)} className={`block w-full border-b border-line-soft px-3 py-2.5 text-left font-medium last:border-b-0 ${b.id === branch.id ? "bg-brand-soft text-accent-2" : "hover:bg-zebra"}`}>
              {b.name}<span className="block text-[12px] font-normal text-ink-soft">{state(b)}</span>
            </button>))}
          </div>
        </>}
        <form onSubmit={save} data-hotkey-form className="rounded-[10px] border border-line bg-white">
          <div className="flex min-h-12 items-center justify-between gap-2 border-b border-line-soft px-4 py-2"><h2 className="text-[15px] font-semibold">{branch.name}</h2>
            {cur.own && canAdd && <button type="button" className="font-medium text-accent-2 hover:underline max-sm:min-h-11" onClick={() => setAdding({ methodId: null })}>+ New account</button>}</div>
          <div className="flex flex-col gap-2 p-4 sm:flex-row">
            {choice(false, "Use the master accounts", "Same methods and accounts as the company.")}
            {choice(true, "Set up its own", "Pick the methods and where the money goes.")}
          </div>
          {message && <div className="px-4 pb-3"><Alert>{message}</Alert></div>}
          <div className="border-t border-line-soft">{methods.map((m) => (
            <div key={m.id} className="grid items-center gap-x-3 gap-y-1.5 border-b border-line-soft px-4 py-2.5 sm:grid-cols-[200px_1fr]">
              <label className="flex items-center gap-2.5 font-medium max-sm:min-h-9">{cur.own && tick(m)}{m.name}</label>
              <div className="min-w-0">{into(m)}</div>
            </div>))}
          </div>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <p className={`mr-auto text-[12.5px] max-sm:w-full ${none ? "text-stop" : "text-ink-soft"}`}>{none ? "Keep at least one method besides Credit." : "Used for new payments. Past payments stay where they are."}</p>
            <Button type="button" variant="secondary" disabled={pending || !dirty} onClick={clear} className="max-sm:flex-1">Cancel</Button>
            <Button type="submit" hotkey="Ctrl+S" disabled={pending || !dirty || none} className="max-sm:flex-1">{pending ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </div>
    )}
    {adding && <NewAccount branch={branch} method={methods.find((m) => m.id === adding.methodId) ?? null} onClose={() => setAdding(null)} onAdded={(a) => {
      setAdded((xs) => [...xs, a]);
      if (adding.methodId) setRow(adding.methodId, { accountId: String(a.id) });
      toast(`${a.name} added`); setAdding(null);
    }} />}
  </>);
}

function NewAccount({ branch, method, onClose, onAdded }: { branch: Branch; method: PaymentMethodOption | null; onClose: () => void; onAdded: (a: Account) => void }) {
  const [type, setType] = useState<"cash" | "upi" | "bank">(!method || method.kind === "cash" ? "cash" : method.kind === "upi" ? "upi" : "bank");
  const [name, setName] = useState(""), [upiId, setUpiId] = useState(""), [opening, setOpening] = useState("");
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const [pending, start] = useTransition();
  const fe = err?.fieldErrors ?? {};
  function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    start(async () => {
      const r = await addBranchAccount({ locationId: branch.id, name, type, upiId: type === "upi" ? upiId.trim() || null : null, openingBalance: opening || "0" } as never);
      if (r.ok) onAdded(r.data); else setErr(r.error);
    });
  }
  return (
    <Modal title={`New account for ${branch.name}`} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Name" required error={fe.name}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`${branch.name} ${{ cash: "cash", upi: "UPI", bank: "bank account" }[type]}`} maxLength={80} autoFocus required /></Field>
        <Field label="Type"><Select value={type} onChange={(e) => setType(e.target.value as typeof type)}><option value="cash">Cash</option><option value="upi">UPI</option><option value="bank">Bank</option></Select></Field>
        {type === "upi" && <Field label="UPI ID" error={fe.upiId} hint="Shared bills of this branch ask to be paid here"><Input value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="shop@bank" /></Field>}
        <Field label="Opening balance" error={fe.openingBalance}><Input type="number" step="any" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0" /></Field>
        <p className="text-[12.5px] text-ink-soft">Only {branch.name} can use this account.</p>
        {err && !err.fieldErrors && <Alert>{err.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} className="max-sm:flex-1">Cancel</Button><Button type="submit" disabled={pending} className="max-sm:flex-1">{pending ? "Adding…" : "Add account"}</Button></div>
      </form>
    </Modal>
  );
}
