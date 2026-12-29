"use client";
import { DEFAULT_LOCATIONS, planLocations } from "@/lib/platform/subscription";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { savePlan, type PlanInput } from "@/lib/services/platform";
import { PRICING_LABELS, SETUPS, SETUP_LABELS } from "@/lib/platform/constants";
import { MODULE_LABELS, OPTIONAL_MODULES, isModuleKey } from "@/lib/modules/registry";
import { PLAN_TEMPLATES, templateModules, type PlanTemplate } from "@/lib/platform/plan-templates";
import type { plans } from "@/lib/db/schema";
import { activeCountries, countryById, countryLabel } from "@/lib/countries";

type Plan = typeof plans.$inferSelect;

/** Create / edit a plan (docs/19 §2). Every pricing style is one form; fields that don't apply hide. */
export function PlanForm({ plan }: { plan: Plan | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [style, setStyle] = useState(plan?.pricingStyle ?? "per_business");
  const [allModules, setAllModules] = useState(!plan?.features.modules);
  // a new plan can start from a template (docs/25 §3.2): it only fills the form
  const [tpl, setTpl] = useState<PlanTemplate | null>(null);
  const pick = (t: PlanTemplate | null) => { setTpl(t); setAllModules(t ? templateModules(t) === null : true); };
  const tplMods = tpl ? templateModules(tpl) : null;
  const oneTime = style === "one_time";
  // country-specific pricing (like Quikpair): a plan for one country is priced in its currency and offered only there
  const [countryId, setCountryId] = useState<number | null>(plan?.countryId ?? null);
  const country = countryById(countryId);
  const cur = country?.currencySymbol ?? "₹";

  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const num = (k: string) => String(fd.get(k) ?? "");
    const input: PlanInput = {
      id: plan?.id ?? null, name: num("name"), description: num("description") || null, pricingStyle: style as PlanInput["pricingStyle"],
      price: Number(num("price") || 0), countryId, currency: country?.currencyCode ?? plan?.currency ?? "INR", period: (oneTime ? "none" : num("period")) as PlanInput["period"],
      devicesIncluded: Number(num("devicesIncluded") || 1), extraDevicePrice: Number(num("extraDevicePrice") || 0), maxDevices: num("maxDevices") ? Number(num("maxDevices")) : null,
      setups: fd.getAll("setups").map(String) as PlanInput["setups"],
      modules: allModules ? null : (fd.getAll("modules").map(String) as NonNullable<PlanInput["modules"]>),
      maxUsers: num("maxUsers") ? Number(num("maxUsers")) : null, maxLocations: num("maxLocations") ? Number(num("maxLocations")) : null,
      trialDays: Number(num("trialDays") || 0), checkinDays: Number(num("checkinDays") || 30), graceDays: Number(num("graceDays") || 0),
      offlineLicenceDays: Number(num("offlineLicenceDays") || 365), updatesMonths: num("updatesMonths") ? Number(num("updatesMonths")) : null,
      isActive: fd.get("isActive") === "on",
    };
    const r = await savePlan(input);
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(plan ? "Plan saved" : "Plan created"); router.push("/admin/plans"); router.refresh();
  };

  return (
    <div className="flex flex-col gap-3">
    {!plan && (
      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2"><h2 className="font-bold">Start from a template</h2><span className="text-[12.5px] text-ink-soft">Fills the name, modules and limits — set the price yourself</span>
          {tpl && <Button type="button" variant="secondary" className="ml-auto" onClick={() => pick(null)}>Blank form</Button>}</div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {PLAN_TEMPLATES.map((t) => {
            const soon = (t.modules ?? []).filter((m) => !isModuleKey(m));
            const have = templateModules(t);
            return (
              <button key={t.key} type="button" onClick={() => pick(t)} aria-pressed={tpl?.key === t.key}
                className={`rounded-lg p-2.5 text-left ${tpl?.key === t.key ? "border-2 border-brand bg-brand-soft p-[9px]" : "border border-line bg-white hover:border-accent"}`}>
                <b className="block text-[13.5px]">{t.name}</b>
                <span className="block text-[12px] text-ink-soft">{t.description}</span>
                <span className="mt-1 block text-[12px]">{have === null ? "All modules" : have.length ? have.map((m) => MODULE_LABELS[m as keyof typeof MODULE_LABELS]).join(", ") : "No optional modules"}</span>
                {soon.length > 0 && <span className="block text-[12px] text-ink-soft">Coming: {soon.map((m) => m.replace("_", " ")).join(", ")}</span>}
                <span className="block text-[12px] text-ink-soft">{t.maxUsers ?? "Any"} users · {planLocations(t)} locations</span>
              </button>
            );
          })}
        </div>
      </Card>
    )}
    <form key={tpl?.key ?? "blank"} action={save} className="grid gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Plan</h2>
        <Field label="Name" required error={err.name}><Input name="name" defaultValue={plan?.name ?? tpl?.name ?? ""} required autoFocus placeholder="e.g. Shop Basic" /></Field>
        <Field label="Description"><Textarea name="description" rows={2} defaultValue={plan?.description ?? tpl?.description ?? ""} /></Field>
        <Field label="Country" hint="Blank = offered to businesses in every country" error={err.countryId}>
          <Select value={countryId ?? ""} onChange={(e) => setCountryId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All countries</option>
            {activeCountries(plan?.countryId).map((c) => <option key={c.id} value={c.id}>{countryLabel(c)} · {c.currencyCode}</option>)}
          </Select>
        </Field>
        <Field label="Pricing">
          <Select value={style} onChange={(e) => setStyle(e.target.value as Plan["pricingStyle"])}>{Object.entries(PRICING_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={style === "per_device" ? `Price per PC (${cur})` : oneTime ? `Price per PC, one-time (${cur})` : `Price (${cur})`} required error={err.price}><Input name="price" inputMode="decimal" defaultValue={plan ? String(Number(plan.price)) : "0"} /></Field>
          {!oneTime && <Field label="Every" error={err.period}><Select name="period" defaultValue={plan?.period === "none" ? "monthly" : plan?.period ?? "monthly"}><option value="monthly">Month</option><option value="quarterly">Quarter</option><option value="yearly">Year</option></Select></Field>}
          {oneTime && <Field label="Updates included (months)" hint="After this it keeps working, without new versions"><Input name="updatesMonths" inputMode="numeric" defaultValue={plan?.updatesMonths ?? 12} /></Field>}
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label={style === "per_business" ? "PCs included" : "PCs (default)"}><Input name="devicesIncluded" inputMode="numeric" defaultValue={plan?.devicesIncluded ?? 1} /></Field>
          {style === "per_business" && <Field label={`Extra PC (${cur} each)`}><Input name="extraDevicePrice" inputMode="decimal" defaultValue={plan ? String(Number(plan.extraDevicePrice)) : "0"} /></Field>}
          <Field label="Max PCs" hint="Blank = no limit"><Input name="maxDevices" inputMode="numeric" defaultValue={plan?.maxDevices ?? ""} /></Field>
        </div>
        <Field label="Free trial (days)" hint="0 = no trial"><Input name="trialDays" inputMode="numeric" defaultValue={plan?.trialDays ?? 14} className="!w-32" /></Field>
        <Checkbox name="isActive" label="Active (can be assigned to businesses)" defaultChecked={plan?.isActive ?? true} />
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">What the plan includes</h2>
        <Field label="Setups allowed" error={err.setups}>
          <div className="grid grid-cols-2 gap-1">{SETUPS.map((k) => <Checkbox key={k} name="setups" value={k} label={SETUP_LABELS[k]} defaultChecked={plan ? plan.setups.includes(k) : k === "cloud"} />)}</div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Max users" hint="Blank = no limit"><Input name="maxUsers" inputMode="numeric" defaultValue={plan?.features.maxUsers ?? tpl?.maxUsers ?? ""} /></Field>
          <Field label="Max locations" hint={`At least ${DEFAULT_LOCATIONS}; blank = ${DEFAULT_LOCATIONS}. One company can be given its own number on its page`} error={err.maxLocations}><Input name="maxLocations" inputMode="numeric" defaultValue={planLocations(plan?.features ?? tpl)} /></Field>
        </div>
        <Field label="Optional modules">
          <Checkbox label="All modules" checked={allModules} onChange={(e) => setAllModules(e.target.checked)} />
          {!allModules && <div className="mt-1 grid grid-cols-3 gap-1">{OPTIONAL_MODULES.map((m) => <Checkbox key={m} name="modules" value={m} label={MODULE_LABELS[m]} defaultChecked={plan?.features.modules?.includes(m) ?? tplMods?.includes(m) ?? false} />)}</div>}
        </Field>
        <h3 className="mt-2 text-[12.5px] font-semibold">Desktop licences</h3>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Check in every (days)"><Input name="checkinDays" inputMode="numeric" defaultValue={plan?.checkinDays ?? 30} /></Field>
          <Field label="Grace (days)" hint="Then read-only"><Input name="graceDays" inputMode="numeric" defaultValue={plan?.graceDays ?? 15} /></Field>
          <Field label="Offline licence (days)" hint="Phone / WhatsApp activation"><Input name="offlineLicenceDays" inputMode="numeric" defaultValue={plan?.offlineLicenceDays ?? 365} /></Field>
        </div>
        <div className="mt-auto flex justify-end"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save plan"}</Button></div>
      </Card>
    </form>
    </div>
  );
}
