"use client";
import { useState, useSyncExternalStore, useTransition } from "react";
import { saveOfflineHosts } from "@/lib/services/business";
import { Alert, Badge, Button, Card, Checkbox, Input } from "@/components/ui";
import { desktop, type HostCheck } from "@/lib/desktop";
import { DEFAULT_HUB_PORT, MAX_OFFLINE_HOSTS, type OfflineHost, type OfflineHosts } from "@/lib/offline-hosts";

const noSubscribe = () => () => {};
type Row = { name: string; address: string; port: string };
const toRow = (h: OfflineHost): Row => ({ name: h.name, address: h.address, port: String(h.port) });

/**
 * Settings › Business › Shop PC for offline (docs/18 §7d). The company's shop PC (hub) address and port; the desktop
 * app on every counter keeps a copy and switches to that PC while the website can't be reached, then back.
 * "Check" runs from this PC (the desktop app), since only a PC on the shop Wi-Fi can reach the address.
 */
export function OfflineHostsCard({ initial, business, thisPc }: { initial: OfflineHosts; business: string | null; thisPc: Array<{ address: string; port: number }> }) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [rows, setRows] = useState<Row[]>(initial.hosts.length ? initial.hosts.map(toRow) : [{ name: "", address: "", port: String(DEFAULT_HUB_PORT) }]);
  const [checks, setChecks] = useState<Record<number, HostCheck | "checking">>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string; fields?: Record<string, string[]> } | null>(null);
  const [pending, start] = useTransition();
  // only the desktop app can reach a shop PC; known on the client only (false while rendering on the server)
  const canCheck = useSyncExternalStore(noSubscribe, () => !!desktop()?.checkHost, () => false);
  const canFind = useSyncExternalStore(noSubscribe, () => !!desktop()?.findHosts, () => false);
  const [finding, setFinding] = useState<string | null>(null);
  // look for this business's shop PC on this PC's Wi-Fi and fill the rows (keeps what is typed, no duplicates)
  const find = async () => {
    const d = desktop();
    if (!d?.findHosts) return;
    setFinding("Looking on this Wi-Fi… (a few seconds)");
    const found = await d.findHosts({ business, ports: rows.map((r) => Number(r.port)).filter((p) => p > 0) });
    const have = new Set(rows.map((r) => `${r.address.trim()}:${r.port}`));
    const fresh = found.filter((f) => !have.has(`${f.address}:${f.port}`));
    setRows((x) => [...x.filter((r) => r.address.trim()), ...fresh.map((f) => ({ name: f.name, address: f.address, port: String(f.port) }))].slice(0, MAX_OFFLINE_HOSTS));
    setChecks({});
    setFinding(found.length
      ? `Found ${found.map((f) => `${f.name || "a shop PC"} at ${f.address}:${f.port}`).join(", ")}${fresh.length ? " — added. Press Save." : " — already in the list."}`
      : "No shop PC of this business found on this Wi-Fi. Is it switched on, with the app open and This PC › Share on shop Wi-Fi on?");
  };

  const set = (i: number, k: keyof Row, v: string) => { setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x))); setChecks((c) => Object.fromEntries(Object.entries(c).filter(([j]) => Number(j) !== i))); };
  const check = async (i: number) => {
    const r = rows[i]!;
    const d = desktop();
    if (!d?.checkHost) return;
    setChecks((c) => ({ ...c, [i]: "checking" }));
    const res = await d.checkHost({ address: r.address.trim(), port: Number(r.port), business });
    setChecks((c) => ({ ...c, [i]: res }));
  };
  const save = () => start(async () => {
    const hosts = rows.filter((r) => r.address.trim()).map((r) => ({ name: r.name, address: r.address, port: r.port }));
    const res = await saveOfflineHosts({ enabled, hosts });
    setMsg(res.ok ? { ok: true, text: "Saved. Each counter picks this up the next time it opens the website." } : { ok: false, text: res.error.message, fields: res.error.fieldErrors });
  });
  const err = (i: number, k: string) => msg?.fields?.[`hosts.${i}.${k}`]?.[0];

  return (
    <Card className="mt-4 flex flex-col gap-3">
      <div>
        <h2 className="font-bold">Shop PC for offline</h2>
        <p className="text-[12px] text-ink-soft">
          Counters that use the website in the desktop app switch to this PC when the internet drops, and come back to the website by themselves when it returns.
          Bills made in between are saved on the shop PC, which sends them to the website once it is online.
        </p>
      </div>
      {msg && <Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
      <Checkbox label="Switch counters to the shop PC when the internet is down" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      <div className="overflow-hidden rounded-md border border-line">
        <div className="grid grid-cols-[1fr_1.3fr_90px_auto] gap-2 border-b border-line bg-app px-2 py-1.5 text-[11.5px] font-semibold text-ink-soft">
          <span>Name</span><span>IP address</span><span>Port</span><span />
        </div>
        {rows.map((r, i) => {
          const c = checks[i];
          return (
            <div key={i} className="border-b border-line-soft px-2 py-1.5 last:border-b-0">
              <div className="grid grid-cols-[1fr_1.3fr_90px_auto] items-center gap-2">
                <Input value={r.name} onChange={(e) => set(i, "name", e.target.value)} placeholder="Counter 1 PC" maxLength={40} aria-label="Name" />
                <Input value={r.address} onChange={(e) => set(i, "address", e.target.value)} placeholder="192.168.1.20" inputMode="decimal" aria-label="IP address" className="font-mono" />
                <Input value={r.port} onChange={(e) => set(i, "port", e.target.value.replace(/\D/g, ""))} inputMode="numeric" maxLength={5} aria-label="Port" className="font-mono" />
                <div className="flex gap-1">
                  {canCheck && <Button type="button" variant="secondary" disabled={!r.address.trim() || c === "checking"} onClick={() => void check(i)}>{c === "checking" ? "Checking…" : "Check"}</Button>}
                  <Button type="button" variant="ghost" aria-label="Remove" onClick={() => { setRows((x) => x.filter((_, j) => j !== i)); setChecks({}); }}>✕</Button>
                </div>
              </div>
              {(err(i, "address") || err(i, "port")) && <div className="mt-1 text-[11.5px] text-red-700">{err(i, "address") ?? err(i, "port")}</div>}
              {c && c !== "checking" && (
                <div className="mt-1 text-[12px]">{c.ok
                  ? <span className="text-accent"><Badge tone="blue">Reachable</Badge> answered in {c.ms} ms{c.hub ? "" : " — but Share on shop Wi-Fi looks off on that PC"}</span>
                  : <span className="text-red-700">{c.error}</span>}</div>
              )}
            </div>
          );
        })}
      </div>
      {finding && <p className="text-[12px] text-ink-soft">{finding}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {canFind && <Button type="button" variant="secondary" disabled={finding === "Looking on this Wi-Fi… (a few seconds)"} onClick={() => void find()}>Find shop PC on this Wi-Fi</Button>}
        {rows.length < MAX_OFFLINE_HOSTS && <Button type="button" variant="secondary" onClick={() => setRows((x) => [...x, { name: "", address: "", port: String(DEFAULT_HUB_PORT) }])}>Add another PC</Button>}
        {thisPc.map((p) => (
          <Button key={p.address} type="button" variant="secondary" onClick={() => setRows((x) => [...x.filter((r) => r.address.trim()), { name: "This PC", address: p.address, port: String(p.port) }].slice(0, MAX_OFFLINE_HOSTS))}>
            Use this PC ({p.address}:{p.port})
          </Button>
        ))}
        <Button type="button" onClick={save} disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
      {!canCheck && <p className="text-[11.5px] text-ink-soft">To find the shop PC automatically or test an address, open this page in the desktop app on a PC connected to the shop Wi-Fi — a browser can&apos;t reach shop PCs from the website.</p>}
      <details className="text-[12.5px]">
        <summary className="cursor-pointer font-semibold">How to set it up</summary>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5">
          <li><b>On the shop PC:</b> install the desktop app, choose <b>Run the shop on this PC</b>, connect it to this business, and turn on <b>This PC › Share on shop Wi-Fi (hub)</b>. Its address is under <b>This PC › Address and QR code</b>; the port is {DEFAULT_HUB_PORT}, or 3018 / 3019 if another program already uses {DEFAULT_HUB_PORT} on that PC (the app says so).</li>
          <li><b>Keep the address fixed:</b> reserve it for that PC in the Wi-Fi router (DHCP reservation), and turn off sleep on that PC.</li>
          <li><b>Here:</b> on the shop PC press <b>Use this PC</b>, or on any counter press <b>Find shop PC on this Wi-Fi</b> (or type the address and port), tick the switch above, and Save.</li>
          <li><b>On every counter:</b> the desktop app on <b>Open the website</b> picks the address up the next time it is online — open any page once after saving.</li>
          <li><b>When the internet drops:</b> the counter opens the shop PC within about 10 seconds — and if the router gave that PC a new address, the counter finds it on the Wi-Fi by itself. Staff sign in there once with their <b>username + PIN</b> (set the PIN while online). A blue note at the bottom shows they are on the shop PC.</li>
          <li><b>When it is back:</b> the counter returns to the website as soon as nobody has touched it for 15 seconds, so a bill being typed is never cut off. Finish or park the bill first.</li>
        </ol>
      </details>
    </Card>
  );
}
