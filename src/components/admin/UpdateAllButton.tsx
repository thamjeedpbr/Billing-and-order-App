"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { updateAllDatabases } from "@/lib/services/log-db-actions";

/** Databases › Update all behind (docs/29 §5): every log and main database behind this build, one after another. */
export function UpdateAllButton({ behind }: { behind: number }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!(await ask({ title: `Update ${behind} database${behind === 1 ? "" : "s"}?`, message: "Each one behind this version is brought up to date in turn — the same as Update now on each. A business keeps working while its database updates; one that fails is marked and the rest carry on.", confirmLabel: "Update all", danger: false }))) return;
    setBusy(true);
    const r = await updateAllDatabases({});
    setBusy(false);
    if (!r.ok) toast(r.error.message, "error");
    else if (r.data.failed) toast(`${r.data.log + r.data.main - r.data.failed} updated — ${r.data.failed} failed: see Needs attention`, "error");
    else toast(`${r.data.log + r.data.main} updated`);
    router.refresh();
  };
  return (<><Button type="button" disabled={busy} onClick={() => void go()}>{busy ? "Updating…" : `Update all behind (${behind})`}</Button>{confirmDialog}</>);
}
