"use client";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { setDeviceDatabaseAddress } from "@/lib/services/platform";
import { TestConnectionButton } from "./DatabaseHelpPanel";

/** The SQL the guide shows: a login for the PCs that owns nothing but can read and write this business's tables (past row security, like our server). */
const ROLE_SQL = `-- in the business's database (Supabase: SQL editor), as the owner
-- bypassrls: the tables keep row security on for tablets; the PCs work like our own server, which isn't bound by it
create role billing_pcs login bypassrls password 'choose-a-long-password';
grant usage on schema public, drizzle to billing_pcs;
grant select, insert, update, delete on all tables in schema public to billing_pcs;
grant usage, select on all sequences in schema public to billing_pcs;
grant execute on all functions in schema public to billing_pcs;
alter default privileges in schema public grant select, insert, update, delete on tables to billing_pcs;
alter default privileges in schema public grant usage, select on sequences to billing_pcs;
alter default privileges in schema public grant execute on functions to billing_pcs;
grant select on all tables in schema drizzle to billing_pcs;`;

/**
 * Super admin › business › Data: Setup D (docs/24 §2) — the login the business's PCs use to work straight on its own
 * database. Never the owner's / postgres login: a separate one that can't create or drop anything. Checked before it is
 * saved; PCs pick up a new one at their next licence renewal (within the plan's check-in days).
 */
export function DirectDatabaseLogin({ businessId, host, planHasD }: { businessId: number; host: string | null; planHasD: boolean }) {
  const { ask, confirmDialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const r = await setDeviceDatabaseAddress({ businessId, databaseUrl: fd.get("databaseUrl") });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(`PCs' login saved — ${r.data.host}`); setOpen(false);
  };
  const remove = async () => {
    if (!(await ask({ title: "Remove the PCs' login?", message: "PCs on setup D stop getting the database login at their next renewal. PCs already running keep the one they have until you also change its password in the database.", confirmLabel: "Remove", danger: true }))) return;
    const r = await setDeviceDatabaseAddress({ businessId, databaseUrl: null });
    if (!r.ok) toast(r.error.message, "error"); else toast("PCs' login removed");
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
        <span className="text-ink-soft">PCs work straight on this database:</span>
        {host ? <b className="font-mono text-[12.5px]">{host}</b> : <span>not set up</span>}
        {!planHasD && <span className="text-[12.5px] text-ink-soft">(the plan doesn&apos;t include setup D, so PCs don&apos;t get it)</span>}
      </div>
      {!open ? (
        <div className="flex gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(true)}>{host ? "Change the PCs' login" : "Set the PCs' login"}</Button>{host && <Button type="button" variant="ghost" onClick={remove}>Remove</Button>}</div>
      ) : (
        <form action={save} className="flex flex-col gap-2 rounded-md border border-line p-3">
          <p className="text-[13px] text-ink-soft">A separate login for the PCs — not the owner&apos;s or <code>postgres</code>. Supabase: use the <b>session</b> pooler (port 5432) or the direct address; the transaction pooler (6543) breaks bill numbers and live updates.</p>
          <details className="text-[12.5px]"><summary className="cursor-pointer font-semibold text-accent">How to make that login</summary><pre className="mt-1 overflow-x-auto rounded bg-zebra p-2 font-mono text-[12px]">{ROLE_SQL}</pre></details>
          <Field label="PostgreSQL address for the PCs" error={err.databaseUrl}><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} required placeholder="postgres://billing_pcs:…@host:5432/postgres" /></Field>
          <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "Checking…" : "Save"}</Button><TestConnectionButton businessId={businessId} existing /><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button></div>
        </form>
      )}
      {confirmDialog}
    </div>
  );
}
