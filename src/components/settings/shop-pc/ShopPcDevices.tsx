"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Choice, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { changeHubDevice, setHubApproval } from "@/lib/services/hub";
import type { ApprovalMode, HubDevice } from "@/lib/desktop/hub";
import type { ActionResult } from "@/lib/validation/common";

/** Settings › Shop PC › Devices (docs/18 §7h): every device that opened this PC; approve, turn off, turn back on, rename, remove. */
type Filter = "all" | "online" | "pending" | "off";
const ICON: Record<HubDevice["kind"], string> = { pc: "🖥", tablet: "📱", browser: "🌐" };
const KIND: Record<HubDevice["via"], string> = { desktop: "Desktop app · counter", android: "Android app · tablet", cookie: "Browser" };

export function ShopPcDevices({ devices, mode }: { devices: HubDevice[]; mode: ApprovalMode }) {
  const router = useRouter();
  const tz = useTimeZone();
  const { ask, askReason, confirmDialog } = useConfirm();
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<number | "mode" | null>(null);
  const [renaming, setRenaming] = useState<HubDevice | null>(null);
  const [name, setName] = useState("");
  const [nameErr, setNameErr] = useState<string[] | undefined>();

  const counts = useMemo(() => ({
    all: devices.length, online: devices.filter((d) => d.online && d.status === "active").length,
    pending: devices.filter((d) => d.status === "pending").length, off: devices.filter((d) => d.status === "off").length,
  }), [devices]);
  const shown = devices.filter((d) => (filter === "all" || (filter === "online" ? d.online && d.status === "active" : d.status === filter))
    && (!q.trim() || `${d.name} ${d.ip ?? ""} ${d.signedIn ?? ""} ${d.code}`.toLowerCase().includes(q.trim().toLowerCase())));

  const done = (r: ActionResult<unknown>, ok: string) => {
    if (r.ok) { toast(ok); router.refresh(); } else toast(r.error.message, "error");
    setBusy(null);
  };
  const run = async (d: HubDevice, op: "approve" | "on" | "remove" | "off", reason?: string) => {
    setBusy(d.id);
    const msg = { approve: `${d.name} can use this PC now`, on: `${d.name} is back on`, remove: `${d.name} removed`, off: `${d.name} turned off` }[op];
    done(await changeHubDevice(op === "off" ? { op, id: d.id, reason } : { op, id: d.id }), msg);
  };
  const turnOff = async (d: HubDevice, refuse = false) => {
    const reason = await askReason({
      title: refuse ? `Refuse ${d.name}?` : `Turn off ${d.name}?`,
      message: `${d.name}${d.ip ? ` (${d.ip})` : ""} can't open this PC until you turn it back on.${d.signedIn ? ` ${d.signedIn} is signed in there and will be signed out.` : ""} It takes effect within a few seconds.`,
      confirmLabel: refuse ? "Refuse" : "Turn off", danger: true, reasonLabel: "Reason (shown on the device and here)",
    });
    if (reason === null) return;
    await run(d, "off", reason || (refuse ? "Not approved" : undefined));
  };
  const remove = async (d: HubDevice) => {
    if (!(await ask({ title: `Remove ${d.name}?`, message: mode === "ask"
      ? "It leaves the list. If it opens this PC again it shows up as a new device waiting for approval."
      : "It leaves the list. If it opens this PC again it is added back as a new device (new devices are allowed automatically).", confirmLabel: "Remove", danger: true }))) return;
    await run(d, "remove");
  };
  const saveName = async () => {
    if (!renaming) return;
    setBusy(renaming.id);
    const r = await changeHubDevice({ op: "rename", id: renaming.id, name });
    if (!r.ok) { setNameErr(r.error.fieldErrors?.name ?? [r.error.message]); setBusy(null); return; }
    setRenaming(null); done(r, "Renamed");
  };
  const setMode = async (m: ApprovalMode) => {
    if (m === mode) return;
    setBusy("mode");
    done(await setHubApproval({ mode: m }), m === "ask" ? "New devices wait for your approval" : "New devices are allowed automatically");
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-brand">
        <b>New devices:</b>
        <span className="flex gap-1.5">
          <Choice on={mode === "ask"} disabled={busy === "mode"} onClick={() => void setMode("ask")}>Ask me first</Choice>
          <Choice on={mode === "auto"} disabled={busy === "mode"} onClick={() => void setMode("auto")}>Allow automatically</Choice>
        </span>
        <span className="min-w-0 flex-1 text-[12.5px]">{mode === "ask"
          ? "A device opening this PC for the first time waits until you approve it here."
          : "Any device on the Wi-Fi can use this PC. A browser you turn off can come back as new by clearing its cookies — choose Ask me first to stop that."}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-[260px]" placeholder="Search name, IP, who's signed in, code…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="flex overflow-hidden rounded-lg border border-line bg-white text-[13px]">
          {([["all", "All"], ["online", "Online"], ["pending", "Waiting"], ["off", "Turned off"]] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} className={`border-r border-line px-3 py-1.5 font-semibold last:border-r-0 ${filter === k ? "bg-brand-soft text-brand" : "text-ink-soft"}`}>{l} {counts[k]}</button>
          ))}
        </span>
      </div>

      <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
        <table className="w-full text-[13px]">
          <thead><tr className="bg-zebra text-left text-[12.5px] text-ink-soft">
            <th className="px-2.5 py-1.5 font-semibold">Device</th><th className="px-2.5 py-1.5 font-semibold">Status</th><th className="px-2.5 py-1.5 font-semibold">Address</th>
            <th className="px-2.5 py-1.5 font-semibold">Signed in</th><th className="px-2.5 py-1.5 font-semibold">App</th><th className="px-2.5 py-1.5 font-semibold">Code</th>
            <th className="px-2.5 py-1.5 font-semibold">First seen</th><th className="px-2.5 py-1.5" />
          </tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-ink-soft">{devices.length ? "No device matches." : "No device has opened this PC yet. Counters, tablets and browsers show up here the first time they open it."}</td></tr>}
            {shown.map((d) => (
              <tr key={d.id} className={`border-t border-line-soft ${d.status === "pending" ? "bg-[#FFF8F8]" : ""} ${d.status === "off" ? "text-ink-soft" : ""}`}>
                <td className="px-2.5 py-2"><div className="flex items-center gap-2.5">
                  <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-md bg-zebra text-[15px]">{ICON[d.kind]}</span>
                  <div className="min-w-0"><b className="block font-semibold">{d.name}</b><span className="text-[12px] text-ink-soft" title={d.userAgent ?? undefined}>{KIND[d.via]}</span></div>
                </div></td>
                <td className="whitespace-nowrap px-2.5 py-2">
                  {d.status === "pending" ? <span className="rounded-full bg-stop-soft px-2 py-0.5 text-[12px] font-semibold text-stop">Waiting for approval</span>
                    : d.status === "off" ? <span title={d.offReason ?? undefined} className="rounded-full bg-[#E3E8F0] px-2 py-0.5 text-[12px] font-semibold text-ink-soft">Turned off</span>
                    : d.online ? <span><i className="mr-1.5 inline-block h-2 w-2 rounded-full bg-accent" />Online</span>
                    : <span className="text-ink-soft"><i className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#B5C0D0]" />Last seen {fmtDateTime(d.lastSeenAt, tz)}</span>}
                  {d.status === "off" && <div className="text-[11.5px] text-ink-soft">{d.offBy ? `By ${d.offBy}` : ""}{d.offAt ? ` · ${fmtDate(d.offAt, tz)}` : ""}{d.offReason ? ` · ${d.offReason}` : ""}</div>}
                </td>
                <td className="px-2.5 py-2 font-mono text-[12.5px]">{d.ip ?? "—"}</td>
                <td className="px-2.5 py-2">{d.signedIn ?? "—"}</td>
                <td className="px-2.5 py-2">{d.appVersion ?? (d.via === "cookie" ? "Browser" : "—")}</td>
                <td className="px-2.5 py-2 font-mono text-[12.5px] font-semibold">{d.code}</td>
                <td className="whitespace-nowrap px-2.5 py-2">{fmtDate(d.firstSeenAt, tz)}</td>
                <td className="px-2.5 py-2"><div className="flex justify-end gap-1.5">
                  {d.status === "pending" && <>
                    <Button type="button" variant="money" disabled={busy === d.id} onClick={() => void run(d, "approve")}>Approve</Button>
                    <Button type="button" variant="secondary" className="text-stop" disabled={busy === d.id} onClick={() => void turnOff(d, true)}>Refuse</Button>
                  </>}
                  {d.status === "active" && <>
                    <Button type="button" variant="secondary" disabled={busy === d.id} onClick={() => { setRenaming(d); setName(d.name); setNameErr(undefined); }}>Rename</Button>
                    <Button type="button" variant="secondary" className="text-stop" disabled={busy === d.id} onClick={() => void turnOff(d)}>Turn off</Button>
                  </>}
                  {d.status === "off" && <>
                    <Button type="button" variant="money" disabled={busy === d.id} onClick={() => void run(d, "on")}>Turn back on</Button>
                    <Button type="button" variant="secondary" disabled={busy === d.id} onClick={() => void remove(d)}>Remove</Button>
                  </>}
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12.5px] text-ink-soft">Bills a device already made stay in the books whatever you do here. Changes reach the device within a few seconds.</p>

      {renaming && <Modal title={`Rename ${renaming.name}`} onClose={() => setRenaming(null)} width="w-[420px]">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
          <Field label="Name on this list" error={nameErr}><Input autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setRenaming(null)}>Cancel</Button><Button type="submit" disabled={busy === renaming.id}>Save</Button></div>
        </form>
      </Modal>}
      {confirmDialog}
    </div>
  );
}
