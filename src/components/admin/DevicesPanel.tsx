"use client";
import { useState } from "react";
import { Badge, Button, Card, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { ActionResult } from "@/lib/validation/common";

/** Copy with a fallback for when the clipboard API is refused (older browser, page not focused). */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const t = document.createElement("textarea");
  t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
  document.body.appendChild(t); t.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  t.remove();
  return ok;
}

export type DeviceRow = { id: number; name: string | null; nodeCode: string | null; platform: string | null; appVersion: string | null; activatedVia: string; lastSeenAt: Date | null; revokedAt: Date | null; createdAt: Date };
export type KeyRow = { id: number; hint: string; usesAllowed: number; uses: number; expiresAt: Date | null; note: string | null; revokedAt: Date | null; createdAt: Date };

/**
 * The business's desktop PCs (docs/19 §6): block one / free its slot. With `keys`, also the activation keys — Super admin
 * only (the business owner sees PCs in Settings › Devices). Actions come in as props, so both screens share this.
 * Each action revalidates its page and its reply carries the fresh page, so there is no second refresh here.
 */
export function DevicesPanel({ devices, keys, onRevoke, onCreateKey, onRevokeKey }: {
  devices: DeviceRow[]; keys?: KeyRow[];
  onRevoke: (deviceId: number) => Promise<ActionResult<{ ok: boolean }>>;
  onCreateKey?: (input: { usesAllowed: number; expiresAt: string | null; note: string | null }) => Promise<ActionResult<{ key: string }>>;
  onRevokeKey?: (keyId: number) => Promise<ActionResult<{ ok: boolean }>>;
}) {
  const tz = useTimeZone();
  const { ask, confirmDialog } = useConfirm();
  const [shown, setShown] = useState<string | null>(null);
  const live = devices.filter((d) => !d.revokedAt);
  const revoke = async (d: DeviceRow) => {
    if (!(await ask({ title: `Remove ${d.name ?? "this PC"}?`, message: "It turns read-only at its next check-in and its slot is free for another PC. Use this for a lost, stolen or replaced PC.", confirmLabel: "Remove PC" }))) return;
    const r = await onRevoke(d.id);
    if (r.ok) toast("PC removed"); else toast(r.error.message, "error");
  };
  const makeKey = async (fd: FormData) => {
    if (!onCreateKey) return;
    const r = await onCreateKey({ usesAllowed: Number(fd.get("usesAllowed") || 1), expiresAt: (fd.get("expiresAt") as string) || null, note: (fd.get("note") as string) || null });
    if (r.ok) setShown(r.data.key); else toast(r.error.message, "error");
  };
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-bold">Desktop PCs <span className="text-[12px] font-normal text-ink-soft">({live.length} active)</span></h2>
      {devices.length === 0 ? <p className="text-[12.5px] text-ink-soft">No PC activated yet.</p> : (
        <div className="overflow-x-auto"><table className="dt"><thead><tr><th>PC</th><th>Series</th><th>Version</th><th>Activated</th><th>Last seen</th><th /></tr></thead>
          <tbody>{devices.map((d) => (
            <tr key={d.id} className={d.revokedAt ? "opacity-50" : ""}>
              <td>{d.name ?? "PC"}<div className="text-[11.5px] text-ink-soft">{d.platform === "win32" ? "Windows" : d.platform === "darwin" ? "Mac" : d.platform ?? ""} · by {d.activatedVia}</div></td>
              <td className="font-mono">{d.nodeCode ?? "—"}</td><td>{d.appVersion ?? "—"}</td><td>{fmtDate(d.createdAt, tz)}</td><td>{d.lastSeenAt ? fmtDateTime(d.lastSeenAt, tz) : "—"}</td>
              <td className="text-right">{d.revokedAt ? <Badge>removed</Badge> : <button className="text-[12px] text-red-700 hover:underline" onClick={() => void revoke(d)}>Remove</button>}</td>
            </tr>
          ))}</tbody></table></div>
      )}
      {keys && onCreateKey && onRevokeKey && (
        <>
          <h3 className="mt-2 text-[13px] font-semibold">Activation keys</h3>
          {shown && <div className="rounded-md border border-[#c9d9f8] bg-brand-soft p-2 text-[13px] text-accent">New key — copy it now, it is not shown again: <span className="select-all font-mono font-bold">{shown}</span>
            <Button type="button" variant="secondary" className="ml-2 !h-7" onClick={() => void copyText(shown).then((ok) => toast(ok ? "Key copied" : "Couldn't copy — select it and press Ctrl+C", ok ? undefined : "error"))}>Copy</Button></div>}
          {keys.length > 0 && (
            <div className="overflow-x-auto"><table className="dt"><thead><tr><th>Key</th><th>Uses</th><th>Expires</th><th>Note</th><th /></tr></thead>
              <tbody>{keys.map((k) => (
                <tr key={k.id} className={k.revokedAt ? "opacity-50" : ""}>
                  <td className="font-mono">…{k.hint}</td><td>{k.uses} / {k.usesAllowed}</td><td>{k.expiresAt ? fmtDate(k.expiresAt, tz) : "—"}</td><td className="text-[12px]">{k.note ?? ""}</td>
                  <td className="text-right">{k.revokedAt ? <Badge>withdrawn</Badge> : <button className="text-[12px] text-red-700 hover:underline" onClick={async () => { const r = await onRevokeKey(k.id); if (r.ok) toast("Key withdrawn"); else toast(r.error.message, "error"); }}>Withdraw</button>}</td>
                </tr>
              ))}</tbody></table></div>
          )}
          <form action={makeKey} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[90px_150px_1fr_auto]">
            <Field label="Uses"><Input name="usesAllowed" inputMode="numeric" defaultValue="1" /></Field>
            <Field label="Expires (optional)"><Input type="date" name="expiresAt" /></Field>
            <Field label="Note"><Input name="note" placeholder="e.g. counter 2" /></Field>
            <Button type="submit">New key</Button>
          </form>
        </>
      )}
      {confirmDialog}
    </Card>
  );
}
