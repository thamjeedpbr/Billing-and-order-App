"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { setBusinessActive } from "@/lib/services/platform";

/** Super admin › business header: switch the whole business off (nobody signs in, its PCs stop renewing) or on again. */
export function BusinessSwitch({ businessId, active }: { businessId: number; active: boolean }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    if (active && !(await ask({ title: "Switch this business off?", message: "Nobody of this business can sign in or bill on the website, and its desktop PCs stop renewing their licence. Its data stays as it is — switch it on again any time.", confirmLabel: "Switch off" }))) return;
    setBusy(true);
    const r = await setBusinessActive({ businessId, active: !active, reason: null });
    setBusy(false);
    if (r.ok) { toast(r.data.active ? "Business switched on" : "Business switched off"); router.refresh(); } else toast(r.error.message, "error");
  };
  return (
    <>
      <Button type="button" variant={active ? "ghost" : "primary"} className={active ? "!text-red-700" : ""} disabled={busy} onClick={() => void flip()}>{busy ? "…" : active ? "Switch off" : "Switch on"}</Button>
      {confirmDialog}
    </>
  );
}
