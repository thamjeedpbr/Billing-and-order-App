"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { savePlan, type PlanInput } from "@/lib/services/platform";
import { OPTIONAL_MODULES, PRICING_LABELS, SETUPS, SETUP_LABELS } from "@/lib/platform/constants";
import type { plans } from "@/lib/db/schema";

type Plan = typeof plans.$inferSelect;

/** Create / edit a plan (docs/19 §2). Every pricing style is one form; fields that don't apply hide. */
export function PlanForm({ plan }: { plan: Plan | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [style, setStyle] = useState(plan?.pricingStyle ?? "per_business");
  const [allModules, setAllModules] = useState(!plan?.features.modules);
  const oneTime = style === "one_time";

  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const num = (k: string) => String(fd.get(k) ?? "");
    const input: PlanInput = {
      id: plan?.id ?? null, name: num("name"), description: num("description") || null, pricingStyle: style as PlanInput["pricingStyle"],
      price: Number(num("price") || 0), currency: "INR", period: (oneTime ? "none" : num("period")) as PlanInput["period"],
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
    <form action={save} className="grid gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Plan</h2>
        <Field label="Name" required error={err.name}><Input name="name" defaultValue={plan?.name ?? ""} required autoFocus placeholder="e.g. Shop Basic" /></Field>
        <Field label="Description"><Textarea name="description" rows={2} defaultValue={plan?.description ?? ""} /></Field>
        <Field label="Pricing">
          <Select value={style} onChange={(e) => setStyle(e.target.value as Plan["pricingStyle"])}>{Object.entries(PRICING_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={style === "per_device" ? "Price per PC (₹)" : oneTime ? "Price per PC, one-time (₹)" : "Price (₹)"} required error={err.price}><Input name="price" inputMode="decimal" defaultValue={plan ? String(Number(plan.price)) : "0"} /></Field>
          {!oneTime && <Field label="Every" error={err.period}><Select name="period" defaultValue={plan?.period === "none" ? "monthly" : plan?.period ?? "monthly"}><option value="monthly">Month</option><option value="quarterly">Quarter</option><option value="yearly">Year</option></Select></Field>}
          {oneTime && <Field label="Updates included (months)" hint="After this it keeps working, without new versions"><Input name="updatesMonths" inputMode="numeric" defaultValue={plan?.updatesMonths ?? 12} /></Field>}
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label={style === "per_business" ? "PCs included" : "PCs (default)"}><Input name="devicesIncluded" inputMode="numeric" defaultValue={plan?.devicesIncluded ?? 1} /></Field>
          {style === "per_business" && <Field label="Extra PC (₹ each)"><Input name="extraDevicePrice" inputMode="decimal" defaultValue={plan ? String(Number(plan.extraDevicePrice)) : "0"} /></Field>}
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
          <Field label="Max users" hint="Blank = no limit"><Input name="maxUsers" inputMode="numeric" defaultValue={plan?.features.maxUsers ?? ""} /></Field>
          <Field label="Max shops" hint="Blank = no limit"><Input name="maxLocations" inputMode="numeric" defaultValue={plan?.features.maxLocations ?? ""} /></Field>
        </div>
        <Field label="Optional modules">
          <Checkbox label="All modules" checked={allModules} onChange={(e) => setAllModules(e.target.checked)} />
          {!allModules && <div className="mt-1 grid grid-cols-3 gap-1">{OPTIONAL_MODULES.map((m) => <Checkbox key={m} name="modules" value={m} label={m} defaultChecked={plan?.features.modules?.includes(m) ?? false} />)}</div>}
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
  );
}
