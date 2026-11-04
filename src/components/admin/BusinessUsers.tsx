"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { impersonateUser, resetUserPasswordAdmin, setUserActiveAdmin, type AdminUser } from "@/lib/services/platform";
import { fmtDateTime } from "@/lib/format";

/**
 * Super admin › business › Users: everyone of the business, with "Log in as" (see the business as them, for up to an
 * hour), a new password, and turning a user on or off. Roles, shops and PINs stay in the business's own Settings › Users.
 */
export function BusinessUsers({ businessId, users, canManage, unreadable, more }: { businessId: number; users: AdminUser[]; canManage: boolean; unreadable: boolean; more?: { href: string; count: number } }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<number | null>(null);
  const [pw, setPw] = useState<AdminUser | null>(null);
  const [pwErr, setPwErr] = useState<string[] | undefined>();

  const loginAs = async (u: AdminUser) => {
    if (!(await ask({ title: `Log in as ${u.name}?`, message: "This browser will show the business exactly as this user sees it, for up to an hour. Anything you do is done as them and is logged. Use “Back to Super admin” at the top to return.", confirmLabel: "Log in as", danger: false }))) return;
    setBusy(u.id);
    const r = await impersonateUser({ businessId, userId: u.id });
    if (!r.ok) { setBusy(null); toast(r.error.message, "error"); return; }
    window.location.replace("/"); // a full load: every screen and cookie now goes by that user
  };
  const toggle = async (u: AdminUser) => {
    if (u.isActive && !(await ask({ title: `Turn off ${u.name}?`, message: "They can't sign in until turned on again. Their bills and records stay.", confirmLabel: "Turn off" }))) return;
    setBusy(u.id);
    const r = await setUserActiveAdmin({ businessId, userId: u.id, active: !u.isActive });
    setBusy(null);
    if (r.ok) { toast(r.data.active ? `${u.name} turned on` : `${u.name} turned off`); router.refresh(); } else toast(r.error.message, "error");
  };
  const savePw = async (fd: FormData) => {
    if (!pw) return;
    const password = String(fd.get("password") ?? "");
    if (password !== String(fd.get("again") ?? "")) { setPwErr(["The two passwords don't match"]); return; }
    setBusy(pw.id); setPwErr(undefined);
    const r = await resetUserPasswordAdmin({ businessId, userId: pw.id, password });
    setBusy(null);
    if (!r.ok) { setPwErr(r.error.fieldErrors?.password ?? [r.error.message]); return; }
    toast(`New password set for ${pw.name}`); setPw(null);
  };

  return (
    <Card>
      <h2 className="flex items-center">Users{more && <Link href={more.href} scroll={false} className="ml-auto text-[13px] font-medium text-accent hover:underline">All {more.count} users</Link>}</h2>
      {unreadable ? <p className="text-[12.5px] text-ink-soft">Couldn&apos;t read this business&apos;s users — its database isn&apos;t reachable right now.</p>
        : !canManage ? <p className="text-[12.5px] text-ink-soft">This business runs on its own PCs — its users are managed there.</p>
        : users.length === 0 ? <p className="text-[12.5px] text-ink-soft">No users.</p> : (
        <table className="dt">
          <thead><tr><th>Name</th><th>Sign-in</th><th>Roles</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>{users.map((u) => (
            <tr key={u.id} className={u.isActive ? "" : "opacity-60"}>
              <td>
                <span className="font-medium">{u.name}</span>
                {u.isOwner && <span className="ml-1.5"><Badge tone="blue">Owner</Badge></span>}
                {!u.isActive && <span className="ml-1.5"><Badge tone="red">Off</Badge></span>}
                {u.isActive && !u.allowLogin && <span className="ml-1.5"><Badge tone="amber">No sign-in</Badge></span>}
              </td>
              <td className="text-[12px]">{u.username}{u.email ? <span className="text-ink-soft"> · {u.email}</span> : null}{!u.hasLogin && <span className="text-ink-soft"> · PIN only</span>}</td>
              <td className="text-[12px]">{u.roles || "—"}</td>
              <td className="text-[12px]">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "never"}</td>
              <td className="whitespace-nowrap text-right">
                <div className="inline-flex gap-1">
                  {u.hasLogin && u.isActive && <Button type="button" variant="secondary" disabled={busy != null} onClick={() => void loginAs(u)}>{busy === u.id ? "…" : "Log in as"}</Button>}
                  {u.hasLogin && <Button type="button" variant="ghost" disabled={busy != null} onClick={() => { setPwErr(undefined); setPw(u); }}>Password</Button>}
                  <Button type="button" variant="ghost" className={u.isActive ? "!text-red-700" : ""} disabled={busy != null} onClick={() => void toggle(u)}>{u.isActive ? "Turn off" : "Turn on"}</Button>
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {pw && (
        <Modal title={`New password — ${pw.name}`} onClose={() => setPw(null)} width="w-[400px]">
          <form action={savePw} className="flex flex-col gap-3">
            <p className="text-[12.5px] text-ink-soft">Replaces their password straight away. Tell them the new one; they can change it after signing in.</p>
            <Field label="New password" error={pwErr}><Input name="password" type="password" autoComplete="new-password" minLength={8} required autoFocus /></Field>
            <Field label="Same password again"><Input name="again" type="password" autoComplete="new-password" minLength={8} required /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setPw(null)}>Cancel</Button><Button type="submit" disabled={busy != null}>{busy ? "Saving…" : "Set password"}</Button></div>
          </form>
        </Modal>
      )}
      {confirmDialog}
    </Card>
  );
}
