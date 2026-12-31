"use client";
import { useState } from "react";
import { Alert, Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { createPrintAgentKey, printJobStatus, revokePrintAgentKey, testPrinter } from "@/lib/services/print-actions";
import { displayTimeZone } from "@/lib/format";
import { labelJobStatusAction, labelPrinterToolAction } from "@/app/(app)/products/labels/actions";
import { LocalDeviceControls, saveCommandsFile, sendToLocalPrinter, useLocalDevice } from "./LabelPrinterBox";
import { BluetoothPrinterPicker } from "./BluetoothPrinting";

type PrinterRow = { id: number; name: string; connection: string; ip: string | null; port: number; profile?: string };
type AgentRow = { id: number; name: string; location: string; lastSeenAt: string | null; version: string | null; isActive: boolean };

/** Printed through the queue: a network address, or Bluetooth (the device it is paired with prints). */
const canQueue = (p: PrinterRow) => p.connection === "bluetooth" || (p.connection === "network" && !!p.ip);

/** Settings › Printers, under the list: Test print per printer, and the print agents that print the website's orders. */
export function PrinterTools({ printers, agents, locations, canTest, canAgents }: {
  printers: PrinterRow[]; agents: AgentRow[]; locations: Array<{ id: number; name: string }>; canTest: boolean; canAgents: boolean;
}) {
  const [test, setTest] = useState<Record<number, string>>({});
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const say = (p: PrinterRow, m: string) => setTest((t) => ({ ...t, [p.id]: m }));
  async function runTest(p: PrinterRow) {
    say(p, "Sending…");
    const r = await testPrinter({ printerId: p.id });
    if (!r.ok) return say(p, r.error.message);
    await follow(p, () => printJobStatus({ jobId: r.data.jobId }));
  }
  /** The shop PC prints it (desktop app), or the device a Bluetooth printer is paired with: follow it for up to 30 s. */
  async function follow(p: PrinterRow, status: () => ReturnType<typeof labelJobStatusAction>) {
    if (p.connection === "bluetooth") window.dispatchEvent(new Event("bt-printers")); // held by this device: print now
    let problem: string | null = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((ok) => setTimeout(ok, 1500));
      const s = await status();
      if (!s.ok) break;
      if (s.data.status === "printed") return say(p, "✓ Printed");
      if (s.data.status === "failed" && s.data.error) { problem = `Not printed yet: ${s.data.error}`; say(p, problem); }
    }
    say(p, problem ?? (p.connection === "bluetooth"
      ? "Waiting — no device has collected it. Open the app on the tablet or PC the printer is paired with, and choose it there (Use on this device)."
      : "Waiting — no PC has collected it. Is the desktop app running at the shop (and, for website orders, a print agent set up below)?"));
  }

  /** Label printers (TSPL / ZPL): a test label or "find the gap", queued — or saved as a .prn file for a USB printer. */
  async function labelTool(p: PrinterRow, what: "test" | "calibrate", download: boolean) {
    if (!download) setTest((x) => ({ ...x, [p.id]: "Sending…" }));
    const r = await labelPrinterToolAction({ printerId: p.id, what, download });
    if (!r.ok) { if (download) toast(r.error.message, "error"); else setTest((x) => ({ ...x, [p.id]: r.error.message })); return; }
    if (download && r.data.commands) { saveCommandsFile(r.data.fileName ?? "label.prn", r.data.commands); return; }
    const jobId = r.data.jobId;
    if (p.connection === "bluetooth" && jobId) return follow(p, () => labelJobStatusAction({ jobId }));
    setTest((x) => ({ ...x, [p.id]: what === "test" ? "Test label queued — the shop PC prints it" : "Calibration queued — the printer feeds a few labels to find the gap" }));
  }

  async function addAgent(fd: FormData) {
    setBusy(true);
    const r = await createPrintAgentKey({ name: String(fd.get("name") ?? ""), locationId: Number(fd.get("locationId")) });
    setBusy(false);
    if (r.ok) setKey(r.data.key); else toast(r.error.message, "error");
  }

  return (
    <div className="mt-4 grid gap-4">
      {canTest && printers.length > 0 && (
        <Card>
          <h2 className="mb-1 font-bold">Test print</h2>
          <p className="mb-2 text-[12px] text-ink-soft">Prints a short test page. Network printers are printed by the desktop app on the shop&apos;s network; Bluetooth printers by the tablet or PC they are paired with.</p>
          <table className="dt"><tbody>{printers.map((p) => (
            <tr key={p.id}>
              <td className="font-medium">{p.name}<div className="text-[11.5px] text-ink-soft">{p.connection === "bluetooth" ? <span className="mt-1 block"><BluetoothPrinterPicker printerId={p.id} printerName={p.name} /></span> : p.connection === "network" ? `${p.ip ?? "no IP"}:${p.port}` : p.connection === "agent_usb" ? "USB — not supported yet, use a network printer" : p.connection === "usb_local" ? "USB on this computer — printed by Chrome / Edge here" : "browser"}</div></td>
              <td className="text-[12.5px]">{test[p.id] ?? ""}</td>
              <td className="whitespace-nowrap text-right">{(p.profile === "tspl" || p.profile === "zpl") && p.connection === "usb_local" ? <LocalLabelTools p={p} onMessage={(m) => setTest((x) => ({ ...x, [p.id]: m }))} /> : p.profile === "tspl" || p.profile === "zpl" ? <span className="inline-flex gap-1">
                <Button variant="secondary" disabled={!canQueue(p)} onClick={() => void labelTool(p, "test", false)}>Test label</Button>
                <Button variant="secondary" disabled={!canQueue(p)} onClick={() => void labelTool(p, "calibrate", false)} title="The printer feeds a few labels and learns where each starts — do it after loading a new roll">Calibrate</Button>
                <Button variant="ghost" onClick={() => void labelTool(p, "test", true)} title="The test label as a file, for a USB printer's own tool">Download .prn</Button>
              </span> : <Button variant="secondary" disabled={!canQueue(p)} onClick={() => void runTest(p)}>Test print</Button>}</td>
            </tr>
          ))}</tbody></table>
        </Card>
      )}
      {canAgents && (
        <Card>
          <h2 className="mb-1 font-bold">Print agents — kitchen tickets for website orders</h2>
          <p className="mb-2 text-[12px] text-ink-soft">
            Orders taken on a shop PC print from that PC by themselves. Orders taken on the website (browser, tablets on the website, online orders) need a PC at the
            shop to print them: create a key here, then in the desktop app open <b>Printing › Print website orders…</b> and paste it.
          </p>
          {key && <Alert tone="success"><div className="font-semibold">Copy this key now — it is shown only once</div><code className="mt-1 block select-all break-all font-mono text-[12px]">{key}</code>
            <Button variant="secondary" className="mt-2" onClick={() => { void navigator.clipboard.writeText(key); toast("Key copied"); }}>Copy key</Button></Alert>}
          <form action={addAgent} className="mb-3 flex flex-wrap items-end gap-2">
            <Field label="PC name"><Input name="name" placeholder="Counter PC" required /></Field>
            <Field label="Location"><Select name="locationId">{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            <Button type="submit" disabled={busy}>Create key</Button>
          </form>
          {agents.length > 0 && <table className="dt"><thead><tr><th>PC</th><th>Location</th><th>Last seen</th><th /></tr></thead><tbody>{agents.map((a) => (
            <tr key={a.id}>
              <td>{a.name}{a.version && <span className="text-[11.5px] text-ink-soft"> · v{a.version}</span>}</td><td>{a.location}</td>
              <td>{!a.isActive ? <Badge tone="red">removed</Badge> : a.lastSeenAt ? new Date(a.lastSeenAt).toLocaleString(undefined, { timeZone: displayTimeZone() }) : <Badge tone="amber">never connected</Badge>}</td>
              <td className="text-right">{a.isActive && <Button variant="secondary" onClick={async () => { const r = await revokePrintAgentKey({ agentId: a.id }); if (!r.ok) toast(r.error.message, "error"); }}>Remove</Button>}</td>
            </tr>
          ))}</tbody></table>}
        </Card>
      )}
    </div>
  );
}

/** Test label / Calibrate / Download .prn for a label printer plugged into this computer: this browser sends them. */
function LocalLabelTools({ p, onMessage }: { p: PrinterRow; onMessage: (m: string) => void }) {
  const local = useLocalDevice(p.id);
  const send = (what: "test" | "calibrate") => {
    sendToLocalPrinter(local, async () => {
      const r = await labelPrinterToolAction({ printerId: p.id, what, download: true });
      if (!r.ok) { onMessage(r.error.message); return null; }
      return r.data.commands;
    }).then((sent) => { if (sent) onMessage(what === "test" ? "✓ Test label sent" : "✓ Calibration sent — the printer feeds a few labels to find the gap"); })
      .catch((e: Error) => { if (e.message !== "No printer was picked" && !/No device selected/i.test(e.message)) onMessage(e.message); });
  };
  const download = async () => {
    const r = await labelPrinterToolAction({ printerId: p.id, what: "test", download: true });
    if (r.ok && r.data.commands) saveCommandsFile(r.data.fileName ?? "label.prn", r.data.commands); else if (!r.ok) toast(r.error.message, "error");
  };
  return (
    <div className="inline-flex flex-col items-end">
      <span className="inline-flex gap-1">
        <Button variant="secondary" disabled={!local.supported} onClick={() => send("test")}>Test label</Button>
        <Button variant="secondary" disabled={!local.supported} onClick={() => send("calibrate")} title="The printer feeds a few labels and learns where each starts — do it after loading a new roll">Calibrate</Button>
        <Button variant="ghost" onClick={() => void download()} title="The test label as a file">Download .prn</Button>
      </span>
      <div className="whitespace-normal text-left"><LocalDeviceControls local={local} /></div>
    </div>
  );
}
