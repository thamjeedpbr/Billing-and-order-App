"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { desktop } from "@/lib/desktop";
import type { GateAnswer } from "@/lib/desktop/hub-id";

/** docs/18 §7h — the waiting / turned-off screen on a counter, tablet or browser of the shop PC. Asks again every 3 s. */
export function HubDeviceScreen() {
  const [a, setA] = useState<GateAnswer | null>(null);
  const [checking, setChecking] = useState(false);
  const ask = async () => {
    setChecking(true);
    try {
      const r = await fetch("/api/hub/me", { cache: "no-store" });
      const j = (await r.json()) as GateAnswer;
      setA(j);
      if (j.status === "active" || j.status === "self") window.location.replace("/");
    } catch { /* the shop PC is off: the app's own offline screen takes over */ }
    finally { setChecking(false); }
  };
  useEffect(() => {
    const first = setTimeout(() => void ask(), 0);
    const t = setInterval(() => void ask(), 3000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, []);
  const d = desktop();
  const change = d?.changeSetup ? () => void d.changeSetup!() : d?.changeConnection ? () => d.changeConnection!() : null;
  const off = a?.status === "off" || a?.status === "mismatch";
  return (
    <div className="grid min-h-[calc(100vh-2rem)] place-items-center px-4">
      <div className="flex w-full max-w-[520px] flex-col items-center gap-3 rounded-2xl border border-line bg-white p-7 text-center">
        <div className={`grid h-14 w-14 place-items-center rounded-full text-2xl ${off ? "bg-stop-soft text-stop" : "bg-brand-soft text-brand"}`}>{off ? "⛔" : "⏳"}</div>
        {!a ? <h1 className="text-[20px] font-semibold">Checking with the shop PC…</h1>
          : a.status === "pending" ? (<>
            <h1 className="text-[20px] font-semibold">Waiting for the shop PC to approve</h1>
            <p className="text-ink-soft">Ask the owner to approve this device on the shop PC{a.pc ? <> (<b>{a.pc}</b>)</> : null}: <b>Settings › Shop PC › Devices</b>.</p>
            {a.code && <div className="text-[30px] font-bold tracking-[.12em] text-brand">{a.code}</div>}
            <p className="text-[12.5px] text-ink-soft">Check the same code shows there. This screen moves on by itself once approved.</p>
          </>) : a.status === "mismatch" ? (<>
            <h1 className="text-[20px] font-semibold">The shop PC doesn&apos;t recognise this device</h1>
            <p className="text-ink-soft">This device&apos;s ID belongs to another device on the shop PC&apos;s list. Ask the owner to remove the old one in <b>Settings › Shop PC › Devices</b>, then press Check again.</p>
          </>) : off ? (<>
            <h1 className="text-[20px] font-semibold">This device was turned off</h1>
            <p className="text-ink-soft">The shop PC{a.pc ? <> ({a.pc})</> : null} turned this device off.{a.reason ? <><br />Reason: <b>{a.reason}</b></> : null}</p>
            <p className="text-[12.5px] text-ink-soft">Ask the owner to turn it back on in Settings › Shop PC › Devices.{a.code ? <> This device&apos;s code: <b>{a.code}</b></> : null}</p>
          </>) : <h1 className="text-[20px] font-semibold">Opening…</h1>}
        <div className="mt-1 flex gap-2">
          <Button type="button" variant="secondary" disabled={checking} onClick={() => void ask()}>Check again</Button>
          {change && <Button type="button" variant="secondary" onClick={change}>{d?.changeSetup ? "Change setup" : "Change connection"}</Button>}
        </div>
      </div>
    </div>
  );
}
