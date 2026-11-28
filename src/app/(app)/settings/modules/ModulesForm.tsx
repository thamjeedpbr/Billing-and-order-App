"use client";
import { useActionState } from "react";
import { saveModulesForm } from "@/lib/services/business";
import { Alert, Button, Card, Field, Select } from "@/components/ui";
import { MODULE_REGISTRY, type ModuleDef } from "@/lib/modules/registry";
import { SHOP_TYPES, SHOP_TYPE_KEYS } from "@/lib/modules/shop-types";
import { ColRow } from "../business/BusinessForm";

const MODULES: readonly ModuleDef[] = MODULE_REGISTRY;
const LABEL = Object.fromEntries(MODULE_REGISTRY.map((m) => [m.key, m.label])) as Record<string, string>;

export function ModulesForm({ enabled, shopType, planModules, planName }: { enabled: Record<string, boolean>; shopType: string; planModules: string[] | null; planName: string | null }) {
  const [state, formAction, pending] = useActionState(saveModulesForm, null);
  const err = state && !state.ok ? state.error : null;
  return (
    <form action={formAction} data-hotkey-form className="max-w-[760px]">
      <Card className="flex flex-col gap-3">
        {state?.ok && <Alert tone="success">Saved.</Alert>}
        {err && <Alert>{err.message}</Alert>}
        <Field label="Kind of shop" hint="Changing it switches that kind's modules on and adds its starter categories — it never switches anything off">
          <Select name="shopType" defaultValue={shopType}>
            {SHOP_TYPE_KEYS.map((k) => <option key={k} value={k}>{SHOP_TYPES[k].label} — {SHOP_TYPES[k].desc}</option>)}
          </Select>
        </Field>
        <p className="text-[12px] text-ink-soft">{planName ? `Plan: ${planName}. ` : ""}Switching a module off hides its menus and permissions; its records are kept and come back when you switch it on again.</p>
        <div className="overflow-hidden rounded border border-line">
          {MODULES.map((m) => {
            // docs/31 §B1: switched by the provider (Super admin) only — shown as it is, never sent
            if (m.adminOnly) return <ColRow key={m.key} label={m.label} hint={m.desc} defaultChecked={Boolean(enabled[m.key])} disabled
              tag={enabled[m.key] ? "🔒 Switched on by your provider" : "🔒 Ask your provider"} />;
            const outOfPlan = !!planModules && !planModules.includes(m.key);
            const needs = (m.requires ?? []).map((r) => LABEL[r] ?? r);
            return <ColRow key={m.key} name={outOfPlan ? undefined : `module_${m.key}`} label={m.label} hint={needs.length ? `${m.desc} · also switches on ${needs.join(", ")}` : m.desc}
              defaultChecked={!outOfPlan && Boolean(enabled[m.key])} disabled={outOfPlan} tag={outOfPlan ? "Not in your plan" : undefined} />;
          })}
        </div>
        <div className="pt-1"><Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save modules"}</Button></div>
      </Card>
    </form>
  );
}
