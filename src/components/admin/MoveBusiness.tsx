"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { moveBusinessToDatabase, removeOldCopy } from "@/lib/services/platform";

/**
 * Super admin › business › Data (docs/20 §6): move a business from the shared database into its own, export its data,
 * and — after a move — remove the old copy from the shared database.
 */
export function MoveBusiness({ businessId, mode }: { businessId: number; mode: "shared" | "moved" }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const move = async (fd: FormData) => {
    if (!(await ask({ title: "Move this business?", message: "Its users are paused while the data is copied (usually under a minute), and continue in the new database when it is done. If anything fails, it stays where it is.", confirmLabel: "Move", danger: false }))) return;
    setBusy(true); setErr({});
    const r = await moveBusinessToDatabase({ businessId, databaseUrl: fd.get("databaseUrl"), directUrl: fd.get("directUrl") || null });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(`Moved: ${r.data.rows} rows in ${r.data.tables} tables`); router.refresh();
  };
  const remove = async () => {
    if (!(await ask({ title: "Remove the old copy?", message: "Deletes this business's rows from the shared database. Its own database is not touched. Export the data first if you want a spare copy.", confirmLabel: "Remove old copy" }))) return;
    setBusy(true);
    const r = await removeOldCopy({ businessId, confirm: "DELETE" });
    setBusy(false);
    if (r.ok) toast("Old copy removed"); else toast(r.error.message, "error");
    router.refresh();
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <a className="inline-flex h-8 items-center rounded-md border border-line px-3 text-[12.5px] font-medium hover:bg-sel" href={`/api/admin/export/${businessId}`}>⬇ Export data</a>
        {mode === "moved" && <Button type="button" variant="ghost" className="!text-red-700" disabled={busy} onClick={() => void remove()}>Remove old copy</Button>}
      </div>
      {mode === "shared" && (
        <form action={move} className="flex flex-col gap-2 rounded-md border border-line p-3">
          <div className="text-[12.5px] font-semibold">Move to its own database</div>
          <Field label="PostgreSQL address (empty database)" error={err.databaseUrl}><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field>
          <Field label="Direct address (optional)" hint="If the address above is a pooler" error={err.directUrl}><Input name="directUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field>
          <div><Button type="submit" disabled={busy}>{busy ? "Moving…" : "Move"}</Button></div>
        </form>
      )}
      {confirmDialog}
    </div>
  );
}
