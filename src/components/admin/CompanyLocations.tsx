"use client";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { Box, Pill, Sub } from "@/components/admin/ui";
import { inr, priceLabel } from "@/lib/platform/admin-format";
import { fmtDateShort } from "@/lib/format";
import { companyPrice, DEFAULT_LOCATIONS_INCLUDED } from "@/lib/platform/subscription";
import type { ModuleOverrides } from "@/lib/modules/registry";
import { addCompanyShop, setCompanyLocations, setCompanyShop, type AdminShop } from "@/lib/services/platform";

const num = (v: string) => (/^\d+(\.\d+)?$/.test(v.trim()) ? v.trim() : null);

/**
 * Super admin › business › Plan: this company's shops (docs/19 §14) — how many it may have, what each costs on top of its
 * price, and each shop's on/off. `shops` is null when they can't be read here (its data is on its PCs, or its database
 * can't be opened): then only the number and the price can be set.
 */
export function CompanyLocations({ businessId, plan, planLimit, custom, overrides, shops, offline, india }: {
  businessId: number; plan: { name: string; price: string; period: string } | null; planLimit: number;
  custom: { customPrice: string | null; customPeriod: string | null }; overrides: ModuleOverrides; shops: AdminShop[] | null; offline: boolean; india: boolean;
}) {
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const own = overrides.maxLocations ?? null;
  const limit = own ?? planLimit;
  const [max, setMax] = useState(own == null ? "" : String(own));
  const [each, setEach] = useState(overrides.locationPrice ? String(Number(overrides.locationPrice)) : "");
  const [included, setIncluded] = useState(overrides.locationsIncluded == null ? "" : String(overrides.locationsIncluded));

  // what the numbers typed so far come to, by the same sum the bill uses
  const typed = plan && companyPrice({ price: plan.price, period: plan.period }, {
    ...custom, moduleOverrides: { maxLocations: Number(num(max) ?? planLimit), locationPrice: num(each) ?? undefined, locationsIncluded: num(included) == null ? undefined : Number(num(included)) },
  });

  const run = async <T,>(call: Promise<{ ok: true; data: T } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } }>, done: (d: T) => string) => {
    setBusy(true); setErrors({});
    const r = await call;
    setBusy(false);
    if (r.ok) { toast(done(r.data)); return true; }
    if (r.error.fieldErrors) setErrors(r.error.fieldErrors); else toast(r.error.message, "error");
    return false;
  };
  const save = () => run(setCompanyLocations({ businessId, max, price: each, included }), (d) => `Up to ${d.limit} location${d.limit === 1 ? "" : "s"} · pays ${priceLabel(d.pays.price, d.pays.period)}`);
  const toggle = async (l: AdminShop) => {
    if (l.on && !(await ask({ title: `Turn off ${l.name}?`, message: "Nobody can make a new bill, order, repair job or purchase in this shop until you turn it on again. Its old bills and stock stay. What the company pays doesn't change: lower the number of locations for that.", confirmLabel: "Turn off" }))) return;
    await run(setCompanyShop({ businessId, locationId: l.id, on: !l.on }), (d) => `${d.name} turned ${d.on ? "on" : "off"}`);
  };
  const add = async (fd: FormData) => {
    const v = (k: string) => String(fd.get(k) ?? "");
    if (await run(addCompanyShop({ businessId, name: v("name"), code: v("code"), city: v("city"), state: v("state"), stateCode: v("stateCode") }), () => `${v("name")} added`)) setAdding(false);
  };
  const full = shops != null && shops.length >= limit;

  return (
    <Box title={<>Shops <span className="text-[12.5px] font-normal text-ink-soft">{shops == null ? `up to ${limit}` : `${shops.length} of ${limit} used`}</span></>} pad>
      {!plan ? <p className="pt-1 text-[13px] text-ink-soft">This company can have {planLimit} locations. Put it on a plan to allow more, or to charge per shop.</p> : (
        <form action={() => void save()} className="flex flex-col gap-2 pt-1">
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label="Shops allowed" hint={`Blank = ${planLimit} (${plan.name} plan)`} error={errors.max}><Input value={max} onChange={(e) => setMax(e.target.value)} inputMode="numeric" placeholder={String(planLimit)} /></Field>
            <Field label="Price per shop (₹)" hint="Blank = no charge per shop" error={errors.price}><Input value={each} onChange={(e) => setEach(e.target.value)} inputMode="decimal" placeholder="0" /></Field>
            <Field label="Shops already in the price" hint={`Blank = ${DEFAULT_LOCATIONS_INCLUDED}`} error={errors.included}><Input value={included} onChange={(e) => setIncluded(e.target.value)} inputMode="numeric" placeholder={String(DEFAULT_LOCATIONS_INCLUDED)} disabled={!num(each)} /></Field>
          </div>
          {typed && (
            <p className="text-[13.5px]">This company pays <b>{priceLabel(typed.price, typed.period)}</b>
              {typed.shops && <span className="text-ink-soft"> = {inr(typed.shops.base)} + {typed.shops.charged} extra shop{typed.shops.charged === 1 ? "" : "s"} × {inr(typed.shops.each)}</span>}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save shops"}</Button>
            <span className="text-[12px] text-ink-soft">
              {shops != null && shops.length > limit ? "It already has more shops than this: they stay, but it can't add another." : "The company can't add a shop past this number."}
              {offline && " Its PCs get a new number the next time they check their licence online."}
            </span>
          </div>
        </form>
      )}
      {shops == null ? <p className="mt-3 border-t border-line-soft pt-3 text-[13px] text-ink-soft">{offline ? "This company works only on its own PCs, so its shops are added there and can't be turned off one by one from here." : "Its shops can't be read right now: its database isn't reachable."}</p> : (
        <div className="mt-3 border-t border-line-soft pt-2">
          <div className="max-lg:overflow-x-auto">
            <table className="dt"><thead><tr><th>Shop</th><th>Last sale</th><th>Status</th><th /></tr></thead>
              <tbody>{shops.map((l) => (
                <tr key={l.id}>
                  <td className="font-medium">{l.name}<Sub>{[l.code, l.city].filter(Boolean).join(" · ")}</Sub></td>
                  <td>{l.lastSale ? fmtDateShort(l.lastSale) : "—"}</td>
                  <td><Pill tone={l.on ? "blue" : "redsoft"}>{l.on ? "On" : "Off"}</Pill>{!l.isActive && <Sub>Marked inactive by the company</Sub>}</td>
                  <td className="whitespace-nowrap text-right"><Button type="button" variant="ghost" className={l.on ? "!text-red-700" : ""} disabled={busy} onClick={() => void toggle(l)}>{l.on ? "Turn off" : "Turn on"}</Button></td>
                </tr>
              ))}</tbody></table>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" disabled={busy || full} onClick={() => { setErrors({}); setAdding(true); }}>Add shop</Button>
            {full && <span className="text-[12px] text-ink-soft">All {limit} are used. Raise “Shops allowed” to add another.</span>}
          </div>
        </div>
      )}
      {adding && (
        <Modal title="Add shop" onClose={() => setAdding(false)} width="w-[440px]">
          <form action={add} className="flex flex-col gap-3">
            <Field label="Shop name" required error={errors.name}><Input name="name" required minLength={2} autoFocus /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Code" hint="Blank = from the name" error={errors.code}><Input name="code" maxLength={20} /></Field>
              <Field label="City" error={errors.city}><Input name="city" /></Field>
              <Field label="State" error={errors.state}><Input name="state" /></Field>
              {india && <Field label="GST state code" hint="2 digits, e.g. 32" error={errors.stateCode}><Input name="stateCode" inputMode="numeric" maxLength={2} /></Field>}
            </div>
            <p className="text-[12.5px] text-ink-soft">The company fills in the address and phone in Settings › Locations, and gives its staff access in Settings › Users.</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Adding…" : "Add shop"}</Button></div>
          </form>
        </Modal>
      )}
      {confirmDialog}
    </Box>
  );
}
