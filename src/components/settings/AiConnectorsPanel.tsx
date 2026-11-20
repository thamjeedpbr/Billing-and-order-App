"use client";
import { useState } from "react";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { copyText } from "@/components/admin/DevicesPanel";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { createPersonalToken, revokeAiConnection, type AiConnectionRow } from "@/lib/services/ai-connections";

/** Settings › AI assistants (docs/26): connector address, a new personal token (shown once), and the connections. */
export function AiConnectorsPanel({ connectorUrl, mine, everyone }: { connectorUrl: string; mine: AiConnectionRow[]; everyone: AiConnectionRow[] | null }) {
  const { ask, confirmDialog } = useConfirm();
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const copy = (text: string, what: string) => void copyText(text).then((ok) => toast(ok ? `${what} copied` : "Couldn't copy — select it and press Ctrl+C", ok ? undefined : "error"));

  const make = async (fd: FormData) => {
    setBusy(true);
    const r = await createPersonalToken({ name: String(fd.get("name") ?? ""), access: fd.get("access") === "write" ? "write" : "read", expiresInDays: Number(fd.get("days") ?? 90) });
    setBusy(false);
    if (r.ok) setShown(r.data.token); else toast(r.error.fieldErrors?.name?.[0] ?? r.error.message, "error");
  };
  const revoke = async (c: AiConnectionRow) => {
    if (!(await ask({ title: `Disconnect ${c.name}?`, message: "The assistant loses access straight away. It can be connected again later.", confirmLabel: "Disconnect" }))) return;
    const r = await revokeAiConnection({ id: c.id });
    if (r.ok) toast("Disconnected"); else toast(r.error.message, "error");
  };

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2">
        <h2 className="font-bold">Connector address</h2>
        <div className="flex flex-wrap items-center gap-2">
          <span className="select-all rounded-md border border-line bg-canvas px-2 py-1 font-mono text-[13px]">{connectorUrl}</span>
          <Button type="button" variant="secondary" className="!h-7" onClick={() => copy(connectorUrl, "Address")}>Copy</Button>
        </div>
        <p className="text-[12.5px] text-ink-soft">
          <b>Claude, ChatGPT and other AI apps</b>: add a custom connector with this address. The app opens a sign-in page here where you choose read only or read &amp; write.
          <br /><b>Claude Code</b>: run <span className="font-mono">claude mcp add --transport http billing {connectorUrl}</span>, then <span className="font-mono">/mcp</span> to sign in — or use a token from below with <span className="font-mono">--header &quot;Authorization: Bearer &lt;token&gt;&quot;</span>.
        </p>
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="font-bold">New personal token</h2>
        <p className="text-[12.5px] text-ink-soft">For AI apps that can&apos;t sign in, or scripts. It works as you, with your permissions. Read only: look things up and run reports. Read &amp; write: changes come with the next update.</p>
        {shown && (
          <div className="rounded-md border border-[#c9d9f8] bg-brand-soft p-2 text-[13px] text-accent">
            Copy it now — it is not shown again: <span className="select-all break-all font-mono font-bold">{shown}</span>
            <Button type="button" variant="secondary" className="ml-2 !h-7" onClick={() => copy(shown, "Token")}>Copy</Button>
          </div>
        )}
        <form action={make} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_150px_130px_auto]">
          <Field label="Name"><Input name="name" required maxLength={60} placeholder="e.g. Claude Code on my laptop" /></Field>
          <Field label="Access"><Select name="access" defaultValue="read"><option value="read">Read only</option><option value="write">Read &amp; write</option></Select></Field>
          <Field label="Expires"><Select name="days" defaultValue="90"><option value="30">in 30 days</option><option value="90">in 90 days</option><option value="365">in a year</option><option value="0">never</option></Select></Field>
          <Button type="submit" disabled={busy}>Make token</Button>
        </form>
      </Card>

      <Connections title="My assistants" rows={mine} onRevoke={revoke} empty="No assistant connected yet." />
      {everyone && <Connections title="Everyone else's" rows={everyone} onRevoke={revoke} showUser empty="Nobody else has connected an assistant." />}
      {confirmDialog}
    </div>
  );
}

function Connections({ title, rows, onRevoke, showUser, empty }: { title: string; rows: AiConnectionRow[]; onRevoke: (c: AiConnectionRow) => void; showUser?: boolean; empty: string }) {
  const tz = useTimeZone();
  const live = rows.filter((r) => !r.revokedAt);
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="font-bold">{title} <span className="text-[12px] font-normal text-ink-soft">({live.length} connected)</span></h2>
      {rows.length === 0 ? <p className="text-[12.5px] text-ink-soft">{empty}</p> : (
        <div className="overflow-x-auto"><table className="dt"><thead><tr><th>Assistant</th>{showUser && <th>User</th>}<th>Access</th><th>Made</th><th>Last used</th><th className="text-right">Calls</th><th>Expires</th><th /></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.id} className={c.revokedAt ? "opacity-50" : ""}>
              <td>{c.name}<div className="font-mono text-[11.5px] text-ink-soft">{c.type === "token" ? `token ${c.tokenPrefix}` : "signed in"}</div></td>
              {showUser && <td>{c.userName}</td>}
              <td>{c.access === "write" ? <Badge tone="amber">Read &amp; write</Badge> : <Badge>Read only</Badge>}</td>
              <td>{fmtDate(c.createdAt, tz)}</td>
              <td>{c.lastUsedAt ? fmtDateTime(c.lastUsedAt, tz) : "—"}</td>
              <td className="text-right tabular-nums">{c.callsCount}</td>
              <td>{c.expiresAt ? fmtDate(c.expiresAt, tz) : "never"}</td>
              <td className="text-right">{c.revokedAt ? <Badge>disconnected</Badge> : <button className="text-[12px] text-red-700 hover:underline" onClick={() => onRevoke(c)}>Disconnect</button>}</td>
            </tr>
          ))}</tbody></table></div>
      )}
    </Card>
  );
}
