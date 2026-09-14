"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteSimpleAction } from "@/lib/crud/actions";

export function DeleteButton({ cfgKey, id, path, label }: { cfgKey: string; id: number; path: string; label: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button type="button" disabled={pending} className="rounded-[3px] px-2 py-1 text-[12px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
      onClick={() => { if (!confirm(`Delete "${label}"?`)) return; start(async () => { const r = await deleteSimpleAction(cfgKey, id, path); if (!r.ok) alert(r.error.message); else router.refresh(); }); }}>
      Delete
    </button>
  );
}
