"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { runTenantMigration, setBusinessActive } from "@/lib/services/platform";
import { LoginAsOwner } from "./LoginAsOwner";

/**
 * Super admin › business header: the three things done most — Log in as owner, Record payment, and More (change plan,
 * update its database, export, switch the business off / on).
 */
export function BusinessHeaderActions({ businessId, name, active, canLogin, hasPlan, cloud }: {
  businessId: number; name: string; active: boolean; canLogin: boolean; hasPlan: boolean; cloud: boolean;
}) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const flip = async () => {
    setOpen(false);
    if (active && !(await ask({ title: `Switch ${name} off?`, message: "Nobody of this business can sign in or bill on the website, and its desktop PCs stop renewing their licence. Its data stays as it is — switch it on again any time.", confirmLabel: "Switch off" }))) return;
    setBusy(true);
    const r = await setBusinessActive({ businessId, active: !active, reason: null });
    setBusy(false);
    if (r.ok) { toast(r.data.active ? "Business switched on" : "Business switched off"); router.refresh(); } else toast(r.error.message, "error");
  };
  const update = async () => {
    setOpen(false); setBusy(true);
    const r = await runTenantMigration({ businessId });
    setBusy(false);
    if (r.ok) toast(`Database up to date (version ${r.data.version})`); else toast(r.error.message, "error");
    router.refresh();
  };
  const item = "block w-full rounded px-3 py-2 text-left text-[13.5px] hover:bg-sel";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canLogin && active && <LoginAsOwner businessId={businessId} name={name} label="Log in as owner" small={false} />}
      {hasPlan && <Link href={`/admin/businesses/${businessId}?tab=plan#payment`} scroll={false} className="inline-flex h-[38px] items-center rounded-lg border border-accent bg-accent px-3.5 text-[14px] font-semibold text-white hover:bg-accent-2">Record payment</Link>}
      <div ref={ref} className="relative">
        <button type="button" disabled={busy} onClick={() => setOpen((o) => !o)} className="inline-flex h-[38px] items-center gap-1 rounded-lg border border-line bg-white px-3.5 text-[14px] font-semibold hover:bg-zebra disabled:opacity-50">{busy ? "Working…" : "More"} <span className="text-[11px]">▾</span></button>
        {open && (
          <div className="absolute right-0 top-11 z-40 w-60 rounded-lg border border-line bg-white p-1 shadow-[0_16px_40px_rgba(11,61,145,.2)]">
            <Link href={`/admin/businesses/${businessId}?tab=plan`} scroll={false} className={item} onClick={() => setOpen(false)}>{hasPlan ? "Change plan" : "Assign a plan"}</Link>
            {cloud && <button type="button" className={item} onClick={() => void update()}>Update its database now</button>}
            <a href={`/api/admin/export/${businessId}`} className={item} onClick={() => setOpen(false)}>Export data</a>
            <div className="my-1 border-t border-line-soft" />
            <button type="button" className={`${item} ${active ? "text-stop" : "font-semibold text-accent"}`} onClick={() => void flip()}>{active ? "Switch business off…" : "Switch business on"}</button>
          </div>
        )}
      </div>
      {confirmDialog}
    </div>
  );
}
