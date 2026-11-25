import Link from "next/link";
import { headers } from "next/headers";
import { Input, SidePanel, Stat } from "@/components/ui";
import { AdminHeader, Box, Empty, Pill, Segments, Sub } from "@/components/admin/ui";
import { AiAdminAction } from "@/components/admin/AiAdminActions";
import { aiAdminActivity, aiAdminConnections, aiAdminOverview, type AiAdminClient, type AiAdminConnFilter } from "@/lib/services/ai-admin";
import { fmtDateShort, fmtDateTime, fmtTime } from "@/lib/format";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export const dynamic = "force-dynamic";

const n = (v: number) => (v ? v.toLocaleString("en-IN") : "—");
const when = (d: Date | null) => {
  if (!d) return "—";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `today ${fmtTime(d)}`;
  if (new Date(now.getTime() - 86_400_000).toDateString() === d.toDateString()) return "yesterday";
  return fmtDateShort(d);
};
const trend = (now: number, before: number) => (!before ? (now ? "none in the 30 days before" : "no calls yet") : `${now >= before ? "+" : ""}${Math.round(((now - before) / before) * 100)}% on the 30 days before`);

function ClientPill({ c }: { c: AiAdminClient }) {
  if (c.blockedAt) return <Pill tone="grey" title={c.blockedReason ?? undefined}>Blocked</Pill>;
  if (c.spoof) return <Pill tone="red" title={`Calls itself "${c.claimed}" but signs in from ${c.host}`}>Unverified</Pill>;
  if (c.verified) return <Pill tone="blue">Verified</Pill>;
  if (c.local) return <Pill tone="soft">On a computer</Pill>;
  return <Pill tone="soft">Other app</Pill>;
}

/** Super admin › AI assistants (docs/26 slice 4, mock-up docs/mockups/ai-assistants.html §3). */
export default async function AiAdminPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const show = one(sp.show) === "connections" ? "connections" : "overview";
  const header = (
    <AdminHeader title="AI assistants" subtitle={<>Connector address <span className="select-all font-mono text-[12.5px] text-ink">{origin}/mcp</span> · last 30 days</>}
      actions={<Segments active={show} href={(k) => (k === "overview" ? "/admin/ai" : "/admin/ai?show=connections")} items={[{ key: "overview", label: "Overview" }, { key: "connections", label: "Connections" }]} />} />
  );
  if (show === "connections") return <div className="flex flex-col gap-3.5">{header}<Connections sp={sp} /></div>;
  const { kpis: k, businesses, clients } = await aiAdminOverview();
  return (
    <div className="flex flex-col gap-3.5">
      {header}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Businesses using it" value={k.using} hint={`of ${k.moduleOn} with the module on`} />
        <Stat label="Connected assistants" value={k.live} hint={`${k.write} can make changes`} tone="blue" />
        <Stat label="Calls" value={k.calls.toLocaleString("en-IN")} hint={trend(k.calls, k.callsBefore)} />
        <Stat label="Changes made" value={k.changes.toLocaleString("en-IN")} hint="bills, payments, stock …" tone="blue" />
        <Stat label="Refused" value={k.refused.toLocaleString("en-IN")} hint="permission, read only, bad input" tone={k.refused ? "red" : "neutral"} />
        <Stat label="AI apps registered" value={k.apps} hint={k.unverified ? `${k.unverified} unverified` : "none unverified"} tone={k.unverified ? "red" : "neutral"} />
      </div>
      <div className="grid min-h-0 gap-3.5 xl:grid-cols-[1.6fr_1fr]">
        <Box title="By business">
          {businesses.length === 0 ? <Empty>No business has AI assistants switched on yet (Business › Modules › AI assistants).</Empty> : (
            <div className="overflow-x-auto">
              <table className="dt">
                <thead><tr><th>Business</th><th>Assistants</th><th className="num">People</th><th className="num">Calls</th><th className="num">Changes</th><th className="num">Refused</th><th>Last used</th><th /></tr></thead>
                <tbody>{businesses.map((b) => (
                  <tr key={b.id}>
                    <td><Link href={`/admin/businesses/${b.id}`} className="font-semibold text-brand hover:underline">{b.name}</Link><Sub>{[b.plan ?? "No plan", b.ownDb ? "own database" : null, b.moduleOn ? null : "module off"].filter(Boolean).join(" · ")}</Sub></td>
                    <td>{b.live ? <>{b.live} <span className="text-[12px] text-ink-soft">· {b.write ? `${b.write} read & write` : "read only"}</span></> : <span className="text-[12px] text-ink-soft">module on, nobody connected</span>}</td>
                    <td className="num">{n(b.people)}</td>
                    <td className="num">{n(b.calls)}</td>
                    <td className="num">{n(b.changes)}</td>
                    <td className={`num ${b.refused ? "text-stop" : ""}`}>{b.live || b.calls ? b.refused : "—"}</td>
                    <td className="whitespace-nowrap">{when(b.lastUsedAt)}</td>
                    <td><div className="flex justify-end gap-3 whitespace-nowrap text-[13px]">
                      <Link href={`/admin/businesses/${b.id}`} className="font-medium text-accent hover:underline">Open</Link>
                      {b.live > 0 && <AiAdminAction kind="disconnect" id={b.id} name={b.name} />}
                    </div></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Box>
        <Box title="AI apps that signed in">
          {clients.length === 0 ? <Empty>No AI app has registered yet. Apps register themselves the first time someone connects.</Empty> : (
            <ul className="flex flex-col">
              {clients.map((c) => (
                <li key={c.id} className={`flex items-start justify-between gap-3 border-t border-line-soft px-3.5 py-2.5 ${c.blockedAt ? "opacity-60" : ""}`}>
                  <div className="min-w-0">
                    <b className="block truncate">{c.name}</b>
                    <Sub>{c.spoof ? `calls itself "${c.claimed}"` : c.host} · {c.connections} connection{c.connections === 1 ? "" : "s"}{c.blockedReason ? ` · ${c.blockedReason}` : ""}</Sub>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <ClientPill c={c} />
                    {c.blockedAt ? <AiAdminAction kind="unblock" id={c.id} name={c.name} /> : !c.verified ? <AiAdminAction kind="block" id={c.id} name={c.name} /> : <Sub>{when(c.lastUsedAt)}</Sub>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Box>
      </div>
    </div>
  );
}

const STATUS = { active: <Pill tone="blue">Active</Pill>, expired: <Pill tone="grey">Expired</Pill>, disconnected: <Pill tone="grey">Disconnected</Pill> };
const KIND = { change: <Pill tone="blue">Done</Pill>, look: <span className="text-[12px] text-ink-soft">ok</span>, refused: <Pill tone="red">Refused</Pill>, waiting: <Pill tone="soft">Waited</Pill> };

/** Every connection across businesses: status / access / type filters, a search, 50 a page, ?conn= opens its activity. */
async function Connections({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const f: AiAdminConnFilter = {
    status: (["active", "expired", "disconnected"] as const).find((x) => x === one(sp.status)) ?? "all",
    access: (["read", "write"] as const).find((x) => x === one(sp.access)) ?? "all",
    type: (["oauth", "token"] as const).find((x) => x === one(sp.type)) ?? "all",
    q: one(sp.q), page: Number(one(sp.page)) || 1,
  };
  const { rows, total, calls24, errors24 } = await aiAdminConnections(f);
  const url = (o: Partial<Record<"status" | "access" | "type" | "q" | "page" | "conn", string>>) => {
    const p = new URLSearchParams({ show: "connections" });
    const merged = { status: f.status, access: f.access, type: f.type, q: f.q ?? "", ...o };
    for (const [k, v] of Object.entries(merged)) if (v && v !== "all" && !(k === "page" && v === "1")) p.set(k, String(v));
    return `/admin/ai?${p}`;
  };
  const connId = Number(one(sp.conn)) || 0;
  const open = connId ? rows.find((r) => r.id === connId) ?? null : null;
  const events = connId ? await aiAdminActivity(connId) : [];
  const pages = Math.max(1, Math.ceil(total / 50));
  return (
    <>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Stat label="Connections found" value={total} />
        <Stat label="Calls · last 24 h" value={calls24.toLocaleString("en-IN")} />
        <Stat label="Errors · last 24 h" value={errors24.toLocaleString("en-IN")} hint="refused, waited for a yes, or failed" tone={errors24 ? "red" : "neutral"} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segments active={f.status!} href={(k) => url({ status: k, page: "1" })} items={[{ key: "all", label: "All" }, { key: "active", label: "Active" }, { key: "expired", label: "Expired" }, { key: "disconnected", label: "Disconnected" }]} />
        <Segments active={f.access!} href={(k) => url({ access: k, page: "1" })} items={[{ key: "all", label: "Any access" }, { key: "write", label: "Read & write" }, { key: "read", label: "Read only" }]} />
        <Segments active={f.type!} href={(k) => url({ type: k, page: "1" })} items={[{ key: "all", label: "Any kind" }, { key: "oauth", label: "Signed in" }, { key: "token", label: "Tokens" }]} />
        <form action="/admin/ai" className="ml-auto flex gap-2">
          <input type="hidden" name="show" value="connections" />
          {f.status !== "all" && <input type="hidden" name="status" value={f.status} />}
          {f.access !== "all" && <input type="hidden" name="access" value={f.access} />}
          {f.type !== "all" && <input type="hidden" name="type" value={f.type} />}
          <Input name="q" defaultValue={f.q} placeholder="Business, assistant or token start…" className="!h-[34px] w-[260px]" data-hotkey="search" />
        </form>
      </div>
      <Box>
        {rows.length === 0 ? <Empty>No connection matches.</Empty> : (
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Assistant</th><th>Business</th><th>Status</th><th>Access</th><th>Last used</th><th className="num">Calls</th><th className="num">Changes</th><th className="num">Refused</th><th>Until</th><th /></tr></thead>
              <tbody>{rows.map((c) => (
                <tr key={c.id} className={c.status === "active" ? "" : "opacity-60"}>
                  <td><Link href={url({ conn: String(c.id), page: String(f.page) })} scroll={false} className="font-semibold text-brand hover:underline">{c.name}</Link><Sub>{c.type === "token" ? "personal token" : "signed in"} · user {c.userId}</Sub></td>
                  <td><Link href={`/admin/businesses/${c.businessId}`} className="text-brand hover:underline">{c.business}</Link></td>
                  <td>{STATUS[c.status]}{c.revokedReason && <Sub>{c.revokedReason}</Sub>}</td>
                  <td>{c.access === "write" ? <Pill tone="blue">Read &amp; write</Pill> : <Pill tone="soft">Read only</Pill>}</td>
                  <td className="whitespace-nowrap">{when(c.lastUsedAt)}</td>
                  <td className="num">{n(c.calls30)}</td><td className="num">{n(c.changes30)}</td><td className={`num ${c.refused30 ? "text-stop" : ""}`}>{n(c.refused30)}</td>
                  <td className="whitespace-nowrap">{c.expiresAt ? fmtDateShort(c.expiresAt) : "never"}</td>
                  <td><div className="flex justify-end gap-3 whitespace-nowrap text-[13px]">
                    <Link href={url({ conn: String(c.id), page: String(f.page) })} scroll={false} className="font-medium text-accent hover:underline">Activity</Link>
                    {c.status === "active" && <AiAdminAction kind="disconnect-one" id={c.id} name={c.name} />}
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-3 border-t border-line-soft px-3.5 py-2 text-[13px]">
            {f.page! > 1 && <Link href={url({ page: String(f.page! - 1) })} className="font-medium text-accent hover:underline">‹ Newer</Link>}
            <span className="text-ink-soft">Page {f.page} of {pages}</span>
            {f.page! < pages && <Link href={url({ page: String(f.page! + 1) })} className="font-medium text-accent hover:underline">Older ›</Link>}
          </div>
        )}
      </Box>
      {connId > 0 && (
        <SidePanel title={open?.name ?? "Activity"} subtitle={open ? `${open.business} · ${open.access === "write" ? "Read & write" : "Read only"}` : undefined} closeHref={url({ page: String(f.page) })}>
          {open && <dl className="mb-3 grid grid-cols-[96px_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-ink-soft">Connected</dt><dd>{fmtDateShort(open.createdAt)} · {open.type === "token" ? "personal token" : "signed in"}</dd>
            <dt className="text-ink-soft">Last used</dt><dd>{open.lastUsedAt ? fmtDateTime(open.lastUsedAt) : "never"}{open.lastUsedIp ? ` · ${open.lastUsedIp}` : ""}</dd>
            <dt className="text-ink-soft">30 days</dt><dd>{open.calls30} calls · {open.changes30} changes · {open.refused30} refused</dd>
          </dl>}
          {events.length === 0 ? <Empty>No calls yet.</Empty> : events.map((e) => (
            <div key={e.id} className="grid grid-cols-[70px_1fr_auto] items-baseline gap-2 border-b border-line-soft py-1.5 text-[13px]">
              <span className="text-[12px] text-ink-soft">{when(e.at)}</span>
              <div className="min-w-0"><span className={e.kind === "change" ? "font-semibold" : ""}>{e.text}</span>{e.result && <span className="font-mono text-[12px] text-ink-soft"> {e.result}</span>}{e.detail && <Sub>{e.detail}</Sub>}</div>
              {KIND[e.kind]}
            </div>
          ))}
        </SidePanel>
      )}
    </>
  );
}
