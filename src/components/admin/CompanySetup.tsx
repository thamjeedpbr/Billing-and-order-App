"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box, Pill } from "@/components/admin/ui";
import { SETUPS, SETUP_LABELS, allowedSetups } from "@/lib/platform/constants";
import { runningSetup, sendState, syncingPcs, type SyncPc } from "@/lib/platform/running-setup";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { ModuleOverrides } from "@/lib/modules/registry";
import { setCompanySetup } from "@/lib/services/platform";

type Setup = (typeof SETUPS)[number];
const HINT: Record<Setup, string> = {
  cloud: "Everything on the website.",
  offline_hub: "One shop PC holds the data; no internet.",
  hub_sync: "One shop PC per shop, synced with the website.",
  per_pc: "Every PC keeps its own copy and syncs.",
  direct: "PCs work straight on the business's own database.",
};
const SEND = { sent: ["Sent everything", "grey"], waiting: ["Bills waiting", "redsoft"], unknown: ["Not reported", "redsoft"] } as const;
const isSync = (k: string) => k === "hub_sync" || k === "per_pc";

/**
 * Super admin › business › Plan: the setups this company may use (docs/18 §0) — from its plan, with this company's own
 * additions and removals, like Modules. What it runs now is worked out from its PCs, not chosen here. Taking cloud sync
 * away is refused while a syncing PC hasn't said it sent everything; the super admin can confirm after checking by hand.
 */
export function CompanySetup({ businessId, planName, planSetups, overrides, pcs, offlineOnly }: {
  businessId: number; planName: string | null; planSetups: string[]; overrides: ModuleOverrides; pcs: SyncPc[]; offlineOnly: boolean;
}) {
  const tz = useTimeZone();
  const saved = useMemo(() => new Set(allowedSetups(planSetups, overrides)), [planSetups, overrides]);
  const [on, setOn] = useState<Set<string>>(saved);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [force, setForce] = useState(false);

  if (!planName) return (
    <Box title="Setup" pad><p className="pt-1 text-[13px] text-ink-soft">No plan yet. Put the company on a plan to choose its setups.</p></Box>
  );

  const running = runningSetup(pcs, offlineOnly);
  const syncing = syncingPcs(pcs);
  const reset = () => { setBlocked(null); setForce(false); };
  const toggle = (k: Setup, want: boolean) => { reset(); setOn((cur) => { const n = new Set(cur); if (want) n.add(k); else n.delete(k); return n; }); };
  const changed = SETUPS.some((k) => on.has(k) !== saved.has(k));
  const added = SETUPS.filter((k) => on.has(k) && !planSetups.includes(k)).length;
  const removed = SETUPS.filter((k) => !on.has(k) && planSetups.includes(k)).length;
  const removingSync = [...saved].some(isSync) && ![...on].some(isSync);

  const save = async () => {
    setBusy(true);
    const r = await setCompanySetup({ businessId, setups: SETUPS.filter((k) => on.has(k)), force });
    setBusy(false);
    if (r.ok) { toast("Setup saved"); reset(); return; }
    if (r.error.fieldErrors?.force) setBlocked(r.error.message);
    else toast(r.error.message, "error");
  };

  return (
    <Box title={<>Setup <span className="text-[12.5px] font-normal text-ink-soft">from the {planName} plan{added || removed ? ` · ${added} added, ${removed} removed for this company` : ""}</span></>}>
      <div className="flex flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-2.5 text-[13px]">
        <span className="text-ink-soft">Running now</span><b>{SETUP_LABELS[running]}</b>
        <span className="text-[12px] text-ink-soft">— from its PCs: {offlineOnly ? "an offline-only business" : syncing.length ? `${syncing.length} PC${syncing.length === 1 ? "" : "s"} syncing with the website` : "no PC syncs with the website"}</span>
        <Link href={`/admin/businesses/${businessId}/offline`} className="ml-auto text-accent hover:underline">{offlineOnly ? "Go back online…" : "Move to offline…"}</Link>
      </div>
      {syncing.length > 0 && (
        <ul className="border-t border-line-soft">
          {syncing.map((d) => {
            const st = sendState(d);
            return (
              <li key={d.id} className="flex flex-wrap items-center gap-2 border-b border-line-soft px-3.5 py-1.5 text-[12.5px] last:border-b-0">
                <span className="font-medium">{d.name ?? "PC"}</span>{d.nodeCode && <span className="font-mono text-ink-soft">{d.nodeCode}</span>}
                {d.isHub != null && <Pill tone="grey">{d.isHub ? "Shop PC (hub)" : "Own copy"}</Pill>}
                <Pill tone={SEND[st][1]}>{SEND[st][0]}</Pill>
                <span className="ml-auto text-ink-soft">last sync {d.syncAt ? fmtDateTime(d.syncAt, tz) : "—"}</span>
              </li>
            );
          })}
        </ul>
      )}
      <ul className="border-t border-line-soft">
        {SETUPS.map((k) => {
          const checked = on.has(k);
          const inPlan = planSetups.includes(k);
          const tag = checked && !inPlan ? <Pill tone="blue">Added</Pill> : !checked && inPlan ? <Pill tone="redsoft">Removed</Pill> : inPlan ? <Pill tone="grey">In plan</Pill> : null;
          return (
            <li key={k} className="border-b border-line-soft last:border-b-0">
              <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2 hover:bg-zebra">
                <input type="checkbox" checked={checked} onChange={(e) => toggle(k, e.target.checked)} className="h-4 w-4 rounded border-line accent-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium">{SETUP_LABELS[k]}</span>
                  <span className="block text-[12px] text-ink-soft">{HINT[k]}</span>
                </span>
                {tag}
              </label>
            </li>
          );
        })}
      </ul>
      {removingSync && !blocked && <p className="border-t border-line-soft px-3.5 py-2 text-[12px] text-ink-soft">Without cloud sync the PCs stop sending bills to the website. Each syncing PC must have sent everything first.</p>}
      {blocked && (
        <div className="border-t border-line-soft bg-stop-soft px-3.5 py-2.5 text-[12.5px]">
          <p className="text-stop">{blocked}</p>
          <label className="mt-1.5 flex items-center gap-2"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="h-4 w-4 accent-accent" />I checked: nothing is left to send</label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-2.5">
        <Button type="button" variant="primary" disabled={busy || !changed || on.size === 0 || (!!blocked && !force)} onClick={save}>{busy ? "Saving…" : "Save setup"}</Button>
        <Button type="button" variant="secondary" disabled={busy || SETUPS.every((k) => on.has(k) === planSetups.includes(k))} onClick={() => { reset(); setOn(new Set(planSetups)); }}>Same as plan</Button>
        <span className="text-[12px] text-ink-soft">PCs pick up a change at their next licence check (at start, then every 6 hours) and offer to restart once.</span>
      </div>
    </Box>
  );
}
