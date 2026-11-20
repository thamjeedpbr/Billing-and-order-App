"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { copyText } from "@/components/admin/DevicesPanel";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDate, fmtDateTime, fmtTime } from "@/lib/format";
import { createPersonalToken, makeAiReadOnly, revokeAiConnection, type AiActivityEvent, type AiConnectionRow } from "@/lib/services/ai-connections";

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

/**
 * Settings › AI assistants (docs/26, mock-up docs/mockups/ai-assistants.html): the address and per-app steps to connect,
 * the connected assistants (Mine / Everyone), and a folded-away personal token. Activity is a side panel (the page).
 */
const copy = (text: string, what: string) => void copyText(text).then((ok) => toast(ok ? `${what} copied` : "Couldn't copy — select it and press Ctrl+C", ok ? undefined : "error"));

type Step = { text: React.ReactNode; cmd?: string; link?: { href: string; label: string } };
type App = { key: string; label: string; steps: (url: string) => Step[]; notes: React.ReactNode[] };

const ASK = <i>&quot;Who am I in Billing &amp; Order?&quot;</i>;
const CONSENT = <>This app&apos;s sign-in page opens: choose <b>Read only</b> or <b>Read &amp; write</b>, then <b>Allow</b>.</>;
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
// Mock-up docs/mockups/ai-assistants.html; steps checked against each app's own screens (and Quikpair's guide).
const APPS: App[] = [
  {
    key: "claude", label: "Claude",
    steps: () => [
      { text: <>In Claude (website or desktop app) open <b>Settings › Connectors</b> and choose <b>Add custom connector</b>.</>, link: { href: "https://claude.ai/settings/connectors", label: "Open Claude connectors" } },
      { text: <>Name it <b>Billing &amp; Order</b>, paste the connector address and click <b>Add</b>. Leave the other fields empty.</> },
      { text: <>Click <b>Connect</b>. {CONSENT}</> },
      { text: <>In a chat, open the tools menu and make sure <b>Billing &amp; Order</b> is on, then ask: {ASK}</> },
    ],
    notes: ["Claude asks you before every change it makes — a bill, a payment, a stock move.", "On a Team or Enterprise plan, an owner adds the connector once in Organization settings › Connectors; then each person clicks Connect.", "The Free plan allows a limited number of custom connectors."],
  },
  {
    key: "chatgpt", label: "ChatGPT",
    steps: () => [
      { text: <>In ChatGPT open <b>Plugins</b>, click <b>Add</b> (top right) and choose <b>Add custom MCP server</b>.</>, link: { href: "https://chatgpt.com/plugins", label: "Open ChatGPT plugins" } },
      { text: <>Name it <b>Billing &amp; Order</b>, paste the connector address as the <b>Server URL</b> and pick <b>OAuth</b> for authentication.</> },
      { text: <>Tick <b>I understand and want to continue</b>, then <b>Create</b>. Continue to Billing &amp; Order: {CONSENT}</> },
      { text: <>Type <b>$billing</b> before your question, or open it in <b>Plugins › Try in chat</b>, and ask: {ASK}</> },
    ],
    notes: ["ChatGPT shows each change and asks you to confirm it before it is made.", "Works on any ChatGPT plan; on Business or Enterprise an admin may have to allow custom plugins."],
  },
  {
    key: "claude-code", label: "Claude Code",
    steps: (url) => [
      { text: <>In a terminal, add the connector:</>, cmd: `claude mcp add --transport http billing ${url}` },
      { text: <>Start <b>claude</b>, type <b>/mcp</b>, pick <b>billing</b> and choose <b>Authenticate</b>. {CONSENT}</> },
      { text: <>Ask: {ASK}</> },
    ],
    notes: [<>Can&apos;t open a browser there (a server, a container)? Make a personal token below and add <span className="font-mono text-[12px]">--header &quot;Authorization: Bearer &lt;token&gt;&quot;</span> to the command instead.</>],
  },
  {
    key: "cursor", label: "Cursor",
    steps: (url) => [
      { text: <>Click <b>Add to Cursor</b>, then <b>Install</b> in Cursor.</>, link: { href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent("Billing & Order")}&config=${encodeURIComponent(b64(JSON.stringify({ url })))}`, label: "Add to Cursor" } },
      { text: <>Or open <b>Cursor Settings › MCP</b>, choose <b>New MCP server</b> and add this to <b>mcp.json</b>:</>, cmd: JSON.stringify({ mcpServers: { billing: { url } } }) },
      { text: <>Next to the server click <b>Connect</b> (or Needs login). {CONSENT}</> },
      { text: <>In the chat (Agent), ask: {ASK}</> },
    ],
    notes: ["Cursor asks before it runs a tool unless you told it to run tools on its own — keep that off for Read & write."],
  },
  {
    key: "vscode", label: "VS Code",
    steps: (url) => [
      { text: <>Click <b>Add to VS Code</b>, then <b>Install</b> in VS Code.</>, link: { href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "billing", type: "http", url }))}`, label: "Add to VS Code" } },
      { text: <>Or run <b>MCP: Add Server</b> from the Command Palette, choose <b>HTTP</b> and paste the address — or add it to <b>.vscode/mcp.json</b>:</>, cmd: JSON.stringify({ servers: { billing: { type: "http", url } } }) },
      { text: <>The first time Copilot Chat (Agent mode) uses it, VS Code asks you to sign in. {CONSENT}</> },
      { text: <>Ask: {ASK}</> },
    ],
    notes: ["VS Code shows each tool call and waits for you to continue."],
  },
  {
    key: "gemini", label: "Gemini CLI",
    steps: (url) => [
      { text: <>Install the Gemini CLI, then add the connector:</>, cmd: `gemini mcp add --transport http billing ${url}` },
      { text: <>Start <b>gemini</b> and run <b>/mcp auth billing</b>. {CONSENT}</> },
      { text: <>Ask: {ASK}</> },
    ],
    notes: ["The Gemini website and app can't add custom connectors yet — only the Gemini CLI."],
  },
  {
    key: "other", label: "Other apps",
    steps: () => [
      { text: <>Any app that takes a remote MCP server over HTTP works: add one and paste the connector address.</> },
      { text: <>If it offers sign-in (OAuth), use it — the app registers itself, then {CONSENT}</> },
      { text: <>If it only takes a header, make a personal token below and set <span className="font-mono text-[12px]">Authorization: Bearer &lt;token&gt;</span>.</> },
    ],
    notes: ["An app that calls itself Claude or ChatGPT but signs in from somewhere else shows as an Unverified app on the sign-in page — don't allow it."],
  },
];

const EXAMPLES = ["How much did we sell today, and how does it compare with last week?", "Who owes us money? List the top 10 with what they owe.", "Which products are low on stock at the main shop?", "Profit and loss for last month, in short.", "Make a bill for Ravi: 2 of the first product on his last bill, paid by UPI. (Read & write)"];
const FAQ: Array<[string, React.ReactNode]> = [
  ["Can it see more than I can?", "No. It works as you, with your role's permissions, in this business only. If your role can't see cost prices, neither can it."],
  ["Will it change things without asking?", "With Read only it can't change anything. With Read & write it shows you what it will do — customer, items, totals — and waits for your yes before each change. The same change is never made twice by a retry."],
  ["What does the app keep?", "For each call: which tool, which action or report, whether it worked and what a change made (e.g. the bill number). Never what you asked or what it answered. Kept for 90 days."],
  ["How do I stop it?", "Disconnect it here, or Make read only. An admin can do the same for anyone in the business."],
  ["What can't it do?", "Cancel or delete bills and payments, users, roles, settings, printing, WhatsApp messages and the POS counter — do those in the app."],
];

/** Things to ask and short answers, under the steps. */
export function AiConnectHelp() {
  return (
    <Card className="grid gap-4 md:grid-cols-2">
      <div className="flex flex-col gap-1.5">
        <h2 className="font-bold">Things to ask</h2>
        <ul className="flex flex-col gap-1 text-[13.5px]">{EXAMPLES.map((e) => <li key={e} className="rounded-md bg-zebra px-2.5 py-1.5">&ldquo;{e}&rdquo;</li>)}</ul>
      </div>
      <div className="flex flex-col gap-1.5">
        <h2 className="font-bold">Questions</h2>
        {FAQ.map(([q, a]) => (
          <details key={q} className="rounded-md border border-line-soft px-2.5 py-1.5 text-[13.5px]">
            <summary className="cursor-pointer font-medium">{q}</summary>
            <p className="mt-1 text-[13px] text-ink-soft">{a}</p>
          </details>
        ))}
      </div>
    </Card>
  );
}

export function AiConnectCard({ connectorUrl }: { connectorUrl: string }) {
  const [key, setKey] = useState("claude");
  const app = APPS.find((a) => a.key === key)!;
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-bold">Connect an AI app</h2>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-[130px] text-[13.5px] font-semibold">Connector address</span>
        <span className="flex h-[34px] min-w-0 max-w-[520px] flex-1 select-all items-center truncate rounded-md border border-line bg-zebra px-3 font-mono text-[13px]">{connectorUrl}</span>
        <Button type="button" variant="secondary" onClick={() => copy(connectorUrl, "Address")}>Copy</Button>
      </div>
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="AI app">
        {APPS.map((a) => (
          <button key={a.key} type="button" role="tab" aria-selected={a.key === key} onClick={() => setKey(a.key)}
            className={cx("h-[32px] rounded-full border px-3.5 text-[13.5px] font-medium", a.key === key ? "border-brand bg-brand text-white" : "border-line bg-white text-ink hover:border-accent")}>
            {a.label}
          </button>
        ))}
      </div>
      <div className="grid gap-4 rounded-md border border-line-soft bg-zebra p-3.5 md:grid-cols-[1fr_300px]">
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-[14px]">
          {app.steps(connectorUrl).map((s, i) => (
            <li key={i}>{s.text}
              {s.link && <a href={s.link.href} target={s.link.href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" className="ml-2 inline-flex h-7 items-center rounded-md border border-accent px-2.5 text-[12.5px] font-semibold text-accent hover:bg-brand-soft">{s.link.label}</a>}
              {s.cmd && (
                <div className="mt-1.5 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-white px-2.5 py-1.5 font-mono text-[12.5px]">{s.cmd}</code>
                  <Button type="button" variant="secondary" className="!h-7" onClick={() => copy(s.cmd!, "Command")}>Copy</Button>
                </div>
              )}
            </li>
          ))}
        </ol>
        <div className="flex flex-col gap-1.5 self-start border-l-[3px] border-accent py-1 pl-3 text-[13px] text-ink-soft">
          <b className="text-ink">Good to know</b>
          {app.notes.map((n, i) => <span key={i}>{n}</span>)}
        </div>
      </div>
    </Card>
  );
}

/** Read & write / Read only — blue and white only (docs/mockups/ai-assistants.html). */
export const AccessPill = ({ access }: { access: "read" | "write" }) => access === "write" ? <Badge tone="blue">Read &amp; write</Badge> : <Badge>Read only</Badge>;

/** Make read only + Disconnect, for the list rows and the Activity panel's footer. */
function useConnectionActions() {
  const { ask, confirmDialog } = useConfirm();
  const router = useRouter();
  const readOnly = async (c: Pick<AiConnectionRow, "id" | "name">) => {
    if (!(await ask({ title: `Make ${c.name} read only?`, message: "It can still look things up and run reports, but can't make bills, payments or any other change. To give write access back, connect it again.", confirmLabel: "Make read only", danger: false }))) return;
    const r = await makeAiReadOnly({ id: c.id });
    if (r.ok) { toast("Now read only"); router.refresh(); } else toast(r.error.message, "error");
  };
  const revoke = async (c: Pick<AiConnectionRow, "id" | "name">, after?: string) => {
    if (!(await ask({ title: `Disconnect ${c.name}?`, message: "The assistant loses access straight away. It can be connected again later.", confirmLabel: "Disconnect" }))) return;
    const r = await revokeAiConnection({ id: c.id });
    if (r.ok) { toast("Disconnected"); if (after) router.push(after); else router.refresh(); } else toast(r.error.message, "error");
  };
  return { readOnly, revoke, confirmDialog };
}

export function AiAssistantsList({ rows, tab, counts, canManage, meId, base }: {
  rows: AiConnectionRow[]; tab: "mine" | "everyone"; counts: { mine: number; everyone: number | null }; canManage: boolean; meId: number; base: string;
}) {
  const tz = useTimeZone();
  const { readOnly, revoke, confirmDialog } = useConnectionActions();
  const href = (q: Record<string, string>) => `${base}?${new URLSearchParams({ ...(tab === "everyone" ? { tab } : {}), ...q })}`;
  const tabCls = (on: boolean) => cx("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium", on ? "bg-brand-soft text-accent-2" : "text-ink-soft hover:text-ink");
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="flex flex-wrap items-center gap-3 font-bold">Assistants
        <span className="flex gap-1">
          <Link href={base} className={tabCls(tab === "mine")}>Mine <span className="text-[12px] opacity-80">{counts.mine}</span></Link>
          {canManage && <Link href={`${base}?tab=everyone`} className={tabCls(tab === "everyone")}>Everyone <span className="text-[12px] opacity-80">{counts.everyone ?? 0}</span></Link>}
        </span>
      </h2>
      {rows.length === 0 ? <p className="text-[13px] text-ink-soft">{tab === "mine" ? "No assistant connected yet — pick your AI app above and follow the steps." : "Nobody in the business has connected an assistant."}</p> : (
        <div className="overflow-x-auto"><table className="dt"><thead><tr>
          <th>Assistant</th><th>Works as</th><th>Access</th><th>Last used</th><th className="text-right">Calls · 30 days</th><th className="text-right">Changes · 30 days</th><th>Until</th><th />
        </tr></thead>
          <tbody>{rows.map((c) => {
            const expired = c.expired;
            return (
            <tr key={c.id} className={c.revokedAt || expired ? "opacity-55" : ""}>
              <td><Link href={href({ activity: String(c.id) })} scroll={false} className="font-medium text-accent hover:underline">{c.name}</Link>
                <div className={cx("text-[12px] text-ink-soft", c.type === "token" && "font-mono")}>{c.type === "token" ? `token ${c.tokenPrefix}…` : `signed in · ${c.clientHost ?? "AI app"}`}</div></td>
              <td>{c.userName}{c.userId === meId && <span className="text-ink-soft"> (you)</span>}</td>
              <td><AccessPill access={c.access} /></td>
              <td className="whitespace-nowrap">{c.lastUsedAt ? fmtDateTime(c.lastUsedAt, tz) : "never"}</td>
              <td className="text-right tabular-nums">{c.calls30 || "—"}</td>
              <td className="text-right tabular-nums">{c.changes30 || "—"}</td>
              <td className="whitespace-nowrap">{c.expiresAt ? fmtDate(c.expiresAt, tz) : "never"}{c.type === "oauth" && !c.revokedAt && !expired && <div className="text-[11.5px] text-ink-soft">renews while in use</div>}</td>
              <td><div className="flex items-center justify-end gap-3 whitespace-nowrap text-[13px]">
                <Link href={href({ activity: String(c.id) })} scroll={false} className="font-medium text-accent hover:underline">Activity</Link>
                {c.revokedAt ? <Badge>Disconnected {fmtDate(c.revokedAt, tz)}</Badge> : expired ? <Badge>Expired — connect again</Badge> : <>
                  {c.access === "write" && <button type="button" className="font-medium text-accent hover:underline" onClick={() => readOnly(c)}>Make read only</button>}
                  <button type="button" className="font-medium text-stop hover:underline" onClick={() => revoke(c)}>Disconnect</button>
                </>}
              </div></td>
            </tr>
          ); })}</tbody></table></div>
      )}
      <PersonalToken />
      {confirmDialog}
    </Card>
  );
}

function PersonalToken() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async (fd: FormData) => {
    setBusy(true);
    const r = await createPersonalToken({ name: String(fd.get("name") ?? ""), access: fd.get("access") === "write" ? "write" : "read", expiresInDays: Number(fd.get("days") ?? 90) });
    setBusy(false);
    if (r.ok) { setShown(r.data.token); router.refresh(); } else toast(r.error.fieldErrors?.name?.[0] ?? r.error.message, "error");
  };
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-md border border-dashed border-line bg-white px-4 py-3 text-[13.5px] text-ink-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span><b className="text-ink">Personal token</b> — only for apps that can&apos;t sign in, or your own scripts. Shown once; works as you.</span>
        {!open && <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Make a token</Button>}
      </div>
      {shown && (
        <div className="rounded-md border border-[#c9d9f8] bg-brand-soft p-2 text-[13px] text-accent">
          Copy it now — it is not shown again: <span className="select-all break-all font-mono font-bold">{shown}</span>
          <Button type="button" variant="secondary" className="ml-2 !h-7" onClick={() => copy(shown, "Token")}>Copy</Button>
        </div>
      )}
      {open && (
        <form action={make} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_150px_130px_auto_auto]">
          <Field label="Name"><Input name="name" required maxLength={60} autoFocus placeholder="e.g. Claude Code on my laptop" /></Field>
          <Field label="Access"><Select name="access" defaultValue="read"><option value="read">Read only</option><option value="write">Read &amp; write</option></Select></Field>
          <Field label="Expires"><Select name="days" defaultValue="90"><option value="30">in 30 days</option><option value="90">in 90 days</option><option value="180">in 180 days</option><option value="365">in a year</option><option value="0">never</option></Select></Field>
          <Button type="submit" disabled={busy}>Make token</Button>
          <Button type="button" variant="secondary" onClick={() => { setOpen(false); setShown(null); }}>Close</Button>
        </form>
      )}
    </div>
  );
}

const STATUS: Record<AiActivityEvent["kind"], React.ReactNode> = {
  change: <Badge tone="blue">Done</Badge>, look: <span className="text-[12px] text-ink-soft">ok</span>,
  refused: <Badge tone="red">Refused</Badge>, waiting: <Badge>Waited</Badge>,
};

/** The Activity side panel's events, newest first (the facts and filter are server-rendered by the page). */
export function AiActivityEvents({ events }: { events: AiActivityEvent[] }) {
  const tz = useTimeZone();
  if (!events.length) return <p className="py-3 text-[13px] text-ink-soft">Nothing here yet.</p>;
  const today = fmtDate(new Date(), tz);
  return (
    <div className="flex flex-col">
      {events.map((e) => (
        <div key={e.id} className="grid grid-cols-[66px_1fr_auto] items-baseline gap-2.5 border-b border-line-soft py-2 text-[13.5px]">
          <span className="text-[12px] text-ink-soft">{fmtDate(e.at, tz) === today ? fmtTime(e.at, tz) : fmtDate(e.at, tz)}</span>
          <div className="min-w-0">
            <span className={e.kind === "change" ? "font-semibold" : ""}>{e.text}</span>
            {e.ref && <> {e.ref.href ? <Link href={e.ref.href} className="font-medium text-accent hover:underline">{e.ref.label}</Link> : <span className="font-medium">{e.ref.label}</span>}</>}
            {e.detail && <span className="block break-words text-[12px] text-ink-soft">{e.detail}</span>}
          </div>
          {STATUS[e.kind]}
        </div>
      ))}
    </div>
  );
}

/** The Activity panel's footer: Make read only, Disconnect. */
export function AiActivityButtons({ c, closeHref }: { c: Pick<AiConnectionRow, "id" | "name" | "access" | "revokedAt">; closeHref: string }) {
  const { readOnly, revoke, confirmDialog } = useConnectionActions();
  if (c.revokedAt) return null;
  return (
    <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
      {c.access === "write" && <Button type="button" variant="secondary" onClick={() => readOnly(c)}>Make read only</Button>}
      <Button type="button" variant="secondary" className="!border-stop !text-stop" onClick={() => revoke(c, closeHref)}>Disconnect</Button>
      {confirmDialog}
    </div>
  );
}
