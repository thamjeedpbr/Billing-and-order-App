"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { signOutAllUsers, signOutUser } from "@/lib/services/users";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";

const AI_NOTE = "AI assistants stay connected — disconnect them in Settings › AI assistants.";

/** Settings › Users row action (permission user.sign_out): end this user's sign-in on every device. */
export function UserSignOutButton({ id, name }: { id: number; name: string }) {
  const [pending, start] = useTransition(); const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  return (<>
    <button disabled={pending} onClick={async () => {
      // Ask before the transition: a dialog opened inside one is held back until the transition ends, so it never shows.
      if (!(await ask({ title: `Sign out ${name}?`, message: `${name} is signed out on every phone, tablet and computer and must sign in again. ${AI_NOTE}`, confirmLabel: "Sign out everywhere" }))) return;
      start(async () => {
        const r = await signOutUser({ id });
        if (r.ok) { toast(`${name} is signed out everywhere`); router.refresh(); } else toast(r.error.message, "error");
      });
    }} className="rounded-md px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel disabled:opacity-40">Sign out</button>
    {confirmDialog}
  </>);
}

/** Settings › Users header: sign everyone out but you (an Admin's sign-in stays unless you are an Admin). */
export function SignOutAllButton() {
  const [pending, start] = useTransition(); const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  return (<>
    <Button variant="secondary" disabled={pending} onClick={async () => {
      if (!(await ask({ title: "Sign out all users?", message: `Everyone but you is signed out on every device and must sign in again. ${AI_NOTE}`, confirmLabel: "Sign out all users" }))) return;
      start(async () => {
        const r = await signOutAllUsers({});
        if (r.ok) { toast(r.data.count === 1 ? "1 user signed out" : `${r.data.count} users signed out`); router.refresh(); } else toast(r.error.message, "error");
      });
    }}>Sign out all users</Button>
    {confirmDialog}
  </>);
}
