"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { setUserActive } from "@/lib/services/users";
import { toast } from "@/components/ui/toast";

export function UserActiveToggle({ id, active, disabled }: { id: number; active: boolean; disabled?: boolean }) {
  const [pending, start] = useTransition(); const router = useRouter();
  return (
    <button disabled={pending || disabled} title={disabled ? "You cannot deactivate yourself" : undefined}
      onClick={() => start(async () => { const r = await setUserActive({ id, active: !active }); if (r.ok) { toast(active ? "User deactivated" : "User activated"); router.refresh(); } else toast(r.error.message, "error"); })}
      className={`rounded-[3px] px-2 py-1 text-[12px] font-semibold hover:bg-sel disabled:opacity-40 ${active ? "text-amber-700" : "text-green-800"}`}>{active ? "Deactivate" : "Activate"}</button>
  );
}
