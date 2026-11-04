"use client";
import { useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { impersonateOwner } from "@/lib/services/platform";

/** "Log in as" the business's owner — from the businesses list and a business's header. */
export function LoginAsOwner({ businessId, name, label = "Log in as", variant = "secondary", small = true }: { businessId: number; name: string; label?: string; variant?: "secondary" | "ghost"; small?: boolean }) {
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!(await ask({ title: `Log in as the owner of ${name}?`, message: "This browser will show the business exactly as its owner sees it, for up to an hour. Anything you do is done as them and is logged. Use “Back to Super admin” at the top to return.", confirmLabel: "Log in as owner", danger: false }))) return;
    setBusy(true);
    const r = await impersonateOwner({ businessId });
    if (!r.ok) { setBusy(false); toast(r.error.message, "error"); return; }
    window.location.replace("/"); // a full load: every screen and cookie now goes by the owner
  };
  return <>
    <Button type="button" variant={variant} className={small ? "!h-7 !px-2.5 !text-[12.5px]" : ""} disabled={busy} onClick={() => void go()}>{busy ? "Opening…" : label}</Button>
    {confirmDialog}
  </>;
}
