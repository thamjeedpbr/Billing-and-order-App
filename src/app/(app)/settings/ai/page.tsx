import { headers } from "next/headers";
import { can, requireSession } from "@/lib/auth/session";
import { Alert, PageHeader, Segmented, SidePanel } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { aiConnectionActivity, listAiConnections } from "@/lib/services/ai-connections";
import { AccessPill, AiActivityButtons, AiActivityEvents, AiAssistantsList, AiConnectCard, AiConnectHelp } from "@/components/settings/AiConnectorsPanel";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const BASE = "/settings/ai";

/**
 * Settings › AI assistants (docs/26, mock-up docs/mockups/ai-assistants.html): connect an AI app, the assistants (Mine;
 * Everyone with ai.manage), and ?activity=<id> opens one's activity in a side panel. Website only.
 */
export const dynamic = "force-dynamic";
export default async function AiAssistantsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (isDesktop()) {
    // the connections are made and kept on the website; the AI button here then opens the chat beside the app
    const site = process.env.DESKTOP_APP_URL;
    return (
      <div className="flex flex-col gap-3"><PageHeader title="AI assistants" />
        <Alert tone="info">Connect an AI assistant once on the website: Settings › AI assistants{site ? <> — <a href={`${site.replace(/\/$/, "")}/settings/ai`} target="_blank" rel="noreferrer" className="font-medium underline">open it</a></> : ""}. Then the AI button at the top opens it beside the app.</Alert>
      </div>
    );
  }
  // say why instead of a bare "not allowed": the module is off (an owner can switch it on), or the role lacks ai.connect
  if (!can(session, "ai.connect")) return (
    <div className="flex flex-col gap-3"><PageHeader title="AI assistants" />
      <Alert tone="info">{session.business?.enabledModules?.ai
        ? "Your role can't connect AI assistants. An admin can allow it in Settings › Roles (AI assistants › Connect)."
        : "AI assistants are switched off for this business. The owner can switch them on in Settings › Business › Modules (if your plan includes them)."}</Alert>
    </div>
  );
  const sp = await searchParams;
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const manage = can(session, "ai.manage");
  const tab = manage && one(sp.tab) === "everyone" ? "everyone" : "mine";
  const [mine, everyone] = await Promise.all([listAiConnections(session, false), manage ? listAiConnections(session, true) : Promise.resolve(null)]);
  const live = (rows: { revokedAt: Date | null }[]) => rows.filter((r) => !r.revokedAt).length;

  const activityId = Number(one(sp.activity)) || 0;
  const filter = (["changes", "refused"] as const).find((f) => f === one(sp.f)) ?? "all";
  const act = activityId ? await aiConnectionActivity({ id: activityId, filter }) : null;
  const tz = session.business?.timeZone ?? null;
  const q = (o: Record<string, string>) => `${BASE}?${new URLSearchParams({ ...(tab === "everyone" ? { tab } : {}), ...o })}`;
  const closeHref = tab === "everyone" ? `${BASE}?tab=everyone` : BASE;

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="AI assistants" subtitle="Claude, ChatGPT and other AI apps can look things up, answer questions and — if you allow it — make bills and payments, as you, with your permissions. Never more." />
      <AiConnectCard connectorUrl={`${origin}/mcp`} />
      <AiConnectHelp />
      <AiAssistantsList rows={tab === "everyone" ? everyone ?? [] : mine} tab={tab} canManage={manage} meId={session.user.id} base={BASE}
        counts={{ mine: live(mine), everyone: everyone ? live(everyone) : null }} />

      {act && !act.ok && (
        <SidePanel title="Activity" closeHref={closeHref}><Alert tone="error">{act.error.message}</Alert></SidePanel>
      )}
      {act?.ok && (() => {
        const { connection: c, events, lastUsedIp } = act.data;
        return (
          <SidePanel title={c.name} subtitle={c.access === "write" ? "Read & write" : "Read only"} closeHref={closeHref}>
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2"><AccessPill access={c.access} />{c.revokedAt && <span className="text-[12.5px] text-ink-soft">Disconnected {fmtDate(c.revokedAt, tz)}{c.revokedReason ? ` — ${c.revokedReason}` : ""}</span>}</div>
              <dl className="grid grid-cols-[100px_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
                <dt className="text-ink-soft">Works as</dt><dd className="font-semibold">{c.userName}</dd>
                <dt className="text-ink-soft">Connected</dt><dd>{fmtDate(c.createdAt, tz)} · {c.type === "token" ? <>personal token <span className="font-mono text-[12.5px]">{c.tokenPrefix}</span></> : `signed in from ${c.clientHost ?? "an AI app"}`}</dd>
                <dt className="text-ink-soft">Last used</dt><dd>{c.lastUsedAt ? `${fmtDateTime(c.lastUsedAt, tz)}${lastUsedIp ? ` · ${maskIp(lastUsedIp)}` : ""}` : "never"}</dd>
                <dt className="text-ink-soft">30 days</dt><dd>{c.calls30} calls · {c.changes30} changes · {c.refused30} refused</dd>
              </dl>
              <Segmented value={filter} href={(f) => q({ activity: String(c.id), ...(f === "all" ? {} : { f }) })}
                options={[{ value: "all", label: "All" }, { value: "changes", label: "Changes" }, { value: "refused", label: "Refused" }]} />
              <AiActivityEvents events={events} />
              <p className="text-[12px] text-ink-soft">Only what each call reached is kept — never what was asked or answered. The last 100 calls are shown.</p>
              <AiActivityButtons c={c} closeHref={closeHref} />
            </div>
          </SidePanel>
        );
      })()}
    </div>
  );
}

/** 49.37.12.200 → 49.37.x.x — enough to tell places apart. */
function maskIp(ip: string) {
  if (ip.includes(".")) return ip.split(".").slice(0, 2).join(".") + ".x.x";
  return ip.split(":").slice(0, 3).join(":") + ":…";
}
