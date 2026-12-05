"use client";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box, Pill } from "@/components/admin/ui";
import { CURRENT_SETUPS, SETUPS, SETUP_LABELS, allowedSetups } from "@/lib/platform/constants";
import type { ModuleOverrides } from "@/lib/modules/registry";
import { setCompanySetup } from "@/lib/services/platform";

type Setup = (typeof SETUPS)[number];
type Current = (typeof CURRENT_SETUPS)[number];
const HINT: Record<Setup, string> = {
  cloud: "Everything on the website.",
  offline_hub: "One shop PC holds the data; no internet.",
  hub_sync: "One shop PC per shop, synced with the website.",
  per_pc: "Every PC keeps its own copy and syncs.",
  direct: "PCs work straight on the business's own database.",
};

/**
 * Super admin › business › Plan: the setups this company may use (docs/18 §0) and the one it runs now. Starts from
 * its plan; ticking one the plan doesn't have adds it for this company only, unticking one it has takes it away —
 * like Modules. "Running now" is what Settings › Business › Setup shows the company.
 */
export function CompanySetup({ businessId, planName, planSetups, overrides, current }: {
  businessId: number; planName: string | null; planSetups: string[]; overrides: ModuleOverrides; current: string | null;
}) {
  const saved = useMemo(() => new Set(allowedSetups(planSetups, overrides)), [planSetups, overrides]);
  const savedCurrent = ((CURRENT_SETUPS as readonly string[]).includes(current ?? "") ? current : "cloud") as Current;
  const [on, setOn] = useState<Set<string>>(saved);
  const [now, setNow] = useState<Current>(savedCurrent);
  const [busy, setBusy] = useState(false);

  if (!planName) return (
    <Box title="Setup" pad><p className="pt-1 text-[13px] text-ink-soft">No plan yet. Put the company on a plan to choose its setups.</p></Box>
  );

  const toggle = (k: Setup, want: boolean) => setOn((cur) => { const n = new Set(cur); if (want) n.add(k); else n.delete(k); return n; });
  const changed = SETUPS.some((k) => on.has(k) !== saved.has(k)) || now !== savedCurrent;
  const added = SETUPS.filter((k) => on.has(k) && !planSetups.includes(k)).length;
  const removed = SETUPS.filter((k) => !on.has(k) && planSetups.includes(k)).length;
  const nowAllowed = on.has(now);

  const save = async () => {
    setBusy(true);
    const r = await setCompanySetup({ businessId, setups: SETUPS.filter((k) => on.has(k)), current: now });
    setBusy(false);
    if (r.ok) toast("Setup saved"); else toast(r.error.message, "error");
  };

  return (
    <Box title={<>Setup <span className="text-[12.5px] font-normal text-ink-soft">from the {planName} plan{added || removed ? ` · ${added} added, ${removed} removed for this company` : ""}</span></>}>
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
      <div className="flex flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-2.5">
        <label className="flex items-center gap-2 text-[13px]">
          <span className="text-ink-soft">Running now</span>
          <select value={now} onChange={(e) => setNow(e.target.value as Current)} className="rounded-md border border-line bg-white px-2 py-1 text-[13px]">
            {CURRENT_SETUPS.map((k) => <option key={k} value={k}>{SETUP_LABELS[k]}</option>)}
          </select>
        </label>
        {!nowAllowed && <span className="text-[12px] text-stop">Tick it above too</span>}
        <Button type="button" variant="primary" disabled={busy || !changed || !nowAllowed || on.size === 0} onClick={save}>{busy ? "Saving…" : "Save setup"}</Button>
        <Button type="button" variant="secondary" disabled={busy || SETUPS.every((k) => on.has(k) === planSetups.includes(k))} onClick={() => setOn(new Set(planSetups))}>Same as plan</Button>
      </div>
      <p className="border-t border-line-soft px-3.5 py-2.5 text-[12px] text-ink-soft">
        &ldquo;Running now&rdquo; is what the company sees in Settings › Business › Setup. For B or C the shop PC still has to be activated with &ldquo;Connect to my cloud business&rdquo; (Devices tab); for D the business must be in its own database and the PCs&apos; login set (Data tab) — this doesn&apos;t move any data.
      </p>
    </Box>
  );
}
