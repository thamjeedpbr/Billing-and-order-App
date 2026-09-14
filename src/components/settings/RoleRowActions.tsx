"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cloneRole, deleteRole } from "@/lib/services/roles";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

export function RoleRowActions({ id, name, isSystem, users, can }: { id: number; name: string; isSystem: boolean; users: number; can: { update: boolean; clone: boolean; delete: boolean } }) {
  const [pending, start] = useTransition(); const [open, setOpen] = useState(false); const router = useRouter();
  const btn = "rounded-[3px] px-2 py-1 text-[12px] font-semibold hover:bg-sel";
  return (
    <span className="whitespace-nowrap">
      {can.update && !isSystem && <Link href={`/settings/roles/${id}`} className={`${btn} text-brand`}>Edit</Link>}
      {isSystem && <Link href={`/settings/roles/${id}`} className={`${btn} text-brand`}>View</Link>}
      {can.clone && <button disabled={pending} onClick={() => start(async () => { const r = await cloneRole({ id }); if (r.ok) { toast(`Cloned "${name}"`); router.push(`/settings/roles/${r.data.id}`); } else toast(r.error.message, "error"); })} className={`${btn} text-ink-soft`}>Clone</button>}
      {can.delete && !isSystem && <button disabled={pending || users > 0} title={users > 0 ? "Remove the role from its users first" : undefined} onClick={() => setOpen(true)} className={`${btn} text-red-700 disabled:opacity-40`}>Delete</button>}
      <ConfirmDialog open={open} title="Delete role" message={`Delete the role "${name}"?`} pending={pending} onCancel={() => setOpen(false)}
        onConfirm={() => start(async () => { const r = await deleteRole({ id }); setOpen(false); if (!r.ok) toast(r.error.message, "error"); else if (!r.data.ok) toast(r.data.reason, "error"); else { toast("Role deleted"); router.refresh(); } })} />
    </span>
  );
}
