"use client";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box, Pill } from "@/components/admin/ui";
import { MODULE_REGISTRY, OPTIONAL_MODULES, allowedModules, withRequired, type ModuleDef, type ModuleOverrides } from "@/lib/modules/registry";
import { setCompanyModules } from "@/lib/services/platform";

/**
 * Super admin › business › Plan: the modules this company may use. Starts from its plan; ticking a module the plan
 * doesn't have adds it for this company only, unticking one it has removes it (docs/19 §13).
 */
export function CompanyModules({ businessId, planName, planModules, overrides }: {
  businessId: number; planName: string | null; planModules: string[] | null; overrides: ModuleOverrides;
}) {
  const inPlan = useMemo(() => new Set<string>(planModules ?? OPTIONAL_MODULES), [planModules]);
  const saved = useMemo(() => new Set<string>(allowedModules(planModules, overrides) ?? OPTIONAL_MODULES), [planModules, overrides]);
  const [on, setOn] = useState<Set<string>>(saved);
  const [busy, setBusy] = useState(false);

  if (!planName) return (
    <Box title="Modules" pad><p className="pt-1 text-[13px] text-ink-soft">No plan yet: the company can use every module. Put it on a plan to choose its modules.</p></Box>
  );

  const toggle = (key: string, want: boolean) => setOn((cur) => {
    const n = new Set(cur);
    if (want) withRequired(key).forEach((m) => n.add(m));
    // switching a module off also switches off what needs it
    else { n.delete(key); for (const m of MODULE_REGISTRY as readonly ModuleDef[]) if (m.requires?.includes(key)) n.delete(m.key); }
    return n;
  });
  const changed = OPTIONAL_MODULES.some((m) => on.has(m) !== saved.has(m));
  const added = OPTIONAL_MODULES.filter((m) => on.has(m) && !inPlan.has(m)).length;
  const removed = OPTIONAL_MODULES.filter((m) => !on.has(m) && inPlan.has(m)).length;

  const save = async () => {
    setBusy(true);
    const r = await setCompanyModules({ businessId, modules: OPTIONAL_MODULES.filter((m) => on.has(m)) });
    setBusy(false);
    if (r.ok) toast("Modules saved"); else toast(r.error.message, "error");
  };

  return (
    <Box title={<>Modules <span className="text-[12.5px] font-normal text-ink-soft">from the {planName} plan{added || removed ? ` · ${added} added, ${removed} removed for this company` : ""}</span></>}>
      <ul className="border-t border-line-soft">
        {(MODULE_REGISTRY as readonly ModuleDef[]).map((m) => {
          const checked = on.has(m.key);
          const tag = checked && !inPlan.has(m.key) ? <Pill tone="blue">Added</Pill> : !checked && inPlan.has(m.key) ? <Pill tone="redsoft">Removed</Pill> : inPlan.has(m.key) ? <Pill tone="grey">In plan</Pill> : null;
          const needs = (m.requires ?? []).map((r) => MODULE_REGISTRY.find((x) => x.key === r)?.label ?? r);
          return (
            <li key={m.key} className="border-b border-line-soft last:border-b-0">
              <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2 hover:bg-zebra">
                <input type="checkbox" checked={checked} onChange={(e) => toggle(m.key, e.target.checked)} className="h-4 w-4 rounded border-line accent-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium">{m.label}</span>
                  <span className="block text-[12px] text-ink-soft">{m.desc}{needs.length ? ` · needs ${needs.join(", ")}` : ""}</span>
                </span>
                {tag}
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-2.5">
        <Button type="button" variant="primary" disabled={busy || !changed} onClick={save}>{busy ? "Saving…" : "Save modules"}</Button>
        <Button type="button" variant="secondary" disabled={busy || OPTIONAL_MODULES.every((m) => on.has(m) === inPlan.has(m))} onClick={() => setOn(new Set(inPlan))}>Same as plan</Button>
        <span className="text-[12px] text-ink-soft">An added module is switched on for the company; it can still switch it off in Settings › Business.</span>
      </div>
    </Box>
  );
}
