"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { desktop } from "@/lib/desktop";
import type { HubDevice, HubProbe } from "@/lib/desktop/hub";
import type { HubCheck } from "@/lib/desktop/hub-checks";

/** Settings › Shop PC › Network (docs/18 §7h): this PC's address, the checks with their fixes, and help for a counter. */
export function ShopPcNetwork({ pc, port, urls, qr, ifaces, probe, checks, devices }: {
  pc: string; port: number; urls: string[]; qr: string | null; ifaces: Array<{ address: string; netmask: string; mac: string; iface: string }>;
  probe: HubProbe | null; checks: HubCheck[]; devices: HubDevice[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"check" | "firewall" | null>(null);
  const hub = desktop()?.hub;
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast(`Couldn't copy — ${text}`, "error"); } };
  const checkAgain = async () => {
    setBusy("check");
    if (hub) await hub.check(); else toast("Only the desktop app can run the PC checks — showing the address checks", "error");
    router.refresh();
    setBusy(null);
  };
  const fixFirewall = async () => {
    if (!hub) return;
    setBusy("firewall");
    const r = await hub.fixFirewall();
    toast(r.ok ? "Firewall rule added" : r.error ?? "Couldn't add the rule", r.ok ? "success" : "error");
    router.refresh();
    setBusy(null);
  };
  const recent = devices.filter((d) => d.status === "active" && d.ip).slice(0, 8);
  const first = urls[0] ?? null;
  const printHelp = () => window.print();

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-4 rounded-[10px] border border-line bg-white p-3.5 sm:flex-row sm:items-center">
          {/* the SVG comes from the qrcode library on this server */}
          {qr ? <div className="w-36 shrink-0" dangerouslySetInnerHTML={{ __html: qr }} /> : null}
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] text-ink-soft">{first ? "Other devices find this PC by themselves — or open this address, or scan" : "Not shared on the Wi-Fi"}</div>
            {first && <div className="select-all break-all font-mono text-[22px] font-bold">{first}</div>}
            <dl className="mt-2 grid grid-cols-[130px_1fr] gap-x-2.5 gap-y-1 text-[13px]">
              <dt className="text-ink-soft">PC name</dt><dd className="font-medium">{pc}</dd>
              {probe?.networkName && <><dt className="text-ink-soft">Network</dt><dd className="font-medium">{probe.networkName}{probe.gateway ? ` · router ${probe.gateway}` : ""}</dd></>}
              {!probe?.networkName && probe?.gateway && <><dt className="text-ink-soft">Router</dt><dd className="font-medium">{probe.gateway}</dd></>}
              {ifaces.length > 0 && <><dt className="text-ink-soft">Addresses</dt><dd className="font-mono text-[12.5px]">{ifaces.map((i) => `${i.address} (${i.iface})`).join(", ")}</dd></>}
              <dt className="text-ink-soft">Port</dt><dd className="font-medium">{port} <span className="text-ink-soft">· spares 3018, 3019 if it&apos;s taken</span></dd>
            </dl>
          </div>
          {first && <div className="flex flex-col gap-1.5"><Button type="button" variant="secondary" onClick={() => void copy(first, "Address")}>Copy address</Button></div>}
        </div>

        <div className="rounded-[10px] border border-line bg-white px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold">Checks</h2>
            <div className="flex items-center gap-2 text-[12px] text-ink-soft">
              {probe && <span>PC checked {new Date(probe.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>}
              <Button type="button" disabled={busy !== null} onClick={() => void checkAgain()}>{busy === "check" ? "Checking…" : "Check again"}</Button>
            </div>
          </div>
          {checks.map((c) => (
            <div key={c.key} className="flex items-start gap-2.5 border-b border-line-soft py-2 last:border-b-0">
              <span className={`mt-0.5 grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full text-[13px] font-bold text-white ${c.ok === true ? "bg-accent" : c.ok === false ? "bg-stop" : "bg-[#B5C0D0]"}`}>{c.ok === true ? "✓" : c.ok === false ? "!" : "–"}</span>
              <div className="min-w-0 flex-1">
                <b className="block">{c.title}</b>
                <div className="text-[12.5px] text-ink-soft">{c.detail}</div>
                {c.fix && <div className="mt-1 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] text-[#7a1c1c]">{c.fix}</div>}
              </div>
              {c.action === "firewall" && hub && <Button type="button" variant="danger" disabled={busy !== null} onClick={() => void fixFirewall()}>{busy === "firewall" ? "Waiting for Windows…" : "Fix it"}</Button>}
              {c.action === "copy-mac" && probe?.mac && <Button type="button" variant="secondary" onClick={() => void copy(probe.mac!, "MAC address")}>Copy MAC</Button>}
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:w-[340px]">
        <div className="rounded-[10px] border border-line bg-white px-3.5 py-2.5">
          <h2 className="text-[15px] font-semibold">A counter can&apos;t connect?</h2>
          <ol className="mt-2 list-decimal pl-5 text-[13px] text-ink-soft">
            <li>Same Wi-Fi as this PC? (not the guest one)</li>
            <li>This PC on, and the app open on it?</li>
            <li>Counter PC: <b>File › Change setup › A counter of the shop PC</b> — it looks for this PC by itself.</li>
            <li>Tablet: <b>Change connection</b> on its sign-in page — it looks too.</li>
            <li>Still nothing: type {first ? <b className="font-mono">{first.replace(/^http:\/\//, "").replace(`:${port}`, port === 3017 ? "" : `:${port}`)}</b> : "this PC's address"} on the counter.</li>
            <li>Fix anything red on the left.</li>
            <li>A counter showing “waiting for approval” or “turned off”: see the Devices tab.</li>
          </ol>
          <div className="mt-2.5 print:hidden"><Button type="button" variant="secondary" onClick={printHelp}>Print this page</Button></div>
        </div>
        <div className="rounded-[10px] border border-line bg-white px-3.5 py-2.5">
          <h2 className="text-[15px] font-semibold">Devices using this PC</h2>
          {recent.length === 0 ? <p className="mt-1.5 text-[13px] text-ink-soft">None yet.</p> : (
            <table className="mt-1.5 w-full text-[13px]"><tbody>
              {recent.map((d) => <tr key={d.id} className="border-b border-line-soft last:border-b-0"><td className="py-1">{d.online ? <i className="mr-1.5 inline-block h-2 w-2 rounded-full bg-accent" /> : <i className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#B5C0D0]" />}{d.name}</td><td className="py-1 text-right font-mono text-[12.5px]">{d.ip}</td></tr>)}
            </tbody></table>
          )}
        </div>
      </div>
    </div>
  );
}
