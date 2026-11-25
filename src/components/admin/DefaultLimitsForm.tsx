"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { saveDefaultLimits } from "@/lib/services/db-size-actions";
import type { LimitDefaults } from "@/lib/services/db-size";

/** Super admin › Databases: the limits a database gets when it has none of its own (docs/29 §5a). */
export function DefaultLimitsForm({ d }: { d: LimitDefaults }) {
  const router = useRouter();
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const r = await saveDefaultLimits({ logLimitMb: fd.get("logLimitMb"), logKeepDays: fd.get("logKeepDays"), mainLimitMb: fd.get("mainLimitMb") });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast("Default limits saved"); setEdit(false); router.refresh();
  };
  if (!edit) return (
    <p className="text-[13px] text-ink-soft">
      <b className="font-semibold text-ink">Defaults:</b> main databases {d.mainLimitMb ? `warn from 80% of ${d.mainLimitMb} MB` : "no limit"} ·
      system log: oldest removed above {d.logLimitMb ? `${d.logLimitMb} MB` : "— (off)"}, always keeping {d.logKeepDays} days.
      {" "}<button type="button" className="font-semibold text-accent hover:underline" onClick={() => setEdit(true)}>Change</button>
    </p>
  );
  return (
    <form action={save} className="flex flex-wrap items-end gap-3">
      <Field label="Main database limit (MB)" hint="Empty = none. Only warns." error={err.mainLimitMb}><Input name="mainLimitMb" inputMode="numeric" defaultValue={d.mainLimitMb ?? ""} className="w-40" /></Field>
      <Field label="System log limit (MB)" hint="Empty = off. 500 MB is Supabase's free size." error={err.logLimitMb}><Input name="logLimitMb" inputMode="numeric" defaultValue={d.logLimitMb ?? ""} className="w-40" /></Field>
      <Field label="Always keep (days)" error={err.logKeepDays}><Input name="logKeepDays" inputMode="numeric" defaultValue={d.logKeepDays} className="w-28" required /></Field>
      <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button><Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button></div>
    </form>
  );
}
