"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { runTenantMigration } from "@/lib/services/platform";

/** Super admin › business › Data: bring its own database up to this version now (docs/20 §4). */
export function TenantActions({ businessId, behind }: { businessId: number; behind: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const r = await runTenantMigration({ businessId });
    setBusy(false);
    if (r.ok) toast(`Database up to date (version ${r.data.version})`); else toast(r.error.message, "error");
    router.refresh();
  };
  return <div><Button type="button" variant={behind ? "primary" : "secondary"} disabled={busy} onClick={() => void run()}>{busy ? "Updating…" : behind ? "Update database now" : "Re-run update"}</Button></div>;
}
