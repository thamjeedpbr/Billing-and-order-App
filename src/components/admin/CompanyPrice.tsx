"use client";
import { useState } from "react";
import { Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box } from "@/components/admin/ui";
import { inr, priceLabel } from "@/lib/platform/admin-format";
import { setCompanyPrice } from "@/lib/services/platform";

/**
 * Super admin › business › Plan: what this company pays, when it differs from the plan (a discount, a yearly deal).
 * Blank = the plan's price / period. Payments then suggest this amount and extend by this period.
 */
export function CompanyPrice({ subscriptionId, plan, custom }: {
  subscriptionId: number; plan: { name: string; price: string; period: string };
  custom: { price: string | null; period: string | null; note: string | null };
}) {
  const [busy, setBusy] = useState(false);
  const oneTime = plan.period === "none";
  const isCustom = custom.price != null || (!!custom.period && custom.period !== plan.period);

  const save = async (fd: FormData) => {
    setBusy(true);
    const r = await setCompanyPrice({ subscriptionId, price: fd.get("price"), period: oneTime ? null : fd.get("period"), note: String(fd.get("note") ?? "") || null });
    setBusy(false);
    if (r.ok) toast(r.data.custom ? `This company now pays ${priceLabel(r.data.price, r.data.period)}` : "Back to the plan's price"); else toast(r.error.message, "error");
  };
  const reset = async () => {
    setBusy(true);
    const r = await setCompanyPrice({ subscriptionId, price: null, period: null, note: null });
    setBusy(false);
    if (r.ok) toast("Back to the plan's price"); else toast(r.error.message, "error");
  };

  return (
    <Box title={<>Price for this company <span className="text-[12.5px] font-normal text-ink-soft">{plan.name} plan: {priceLabel(plan.price, plan.period)}</span></>} pad>
      <form action={save} className="flex flex-col gap-2 pt-1">
        <div className="grid gap-2 sm:grid-cols-[160px_170px_1fr]">
          <Field label="Price (₹)" hint={`Blank = ${inr(plan.price)}`}><Input name="price" inputMode="decimal" defaultValue={custom.price != null ? String(Number(custom.price)) : ""} placeholder={String(Number(plan.price))} /></Field>
          {!oneTime && (
            <Field label="Billed every">
              <Select name="period" defaultValue={custom.period ?? ""}>
                <option value="">As the plan ({plan.period})</option>
                <option value="monthly">Month</option>
                <option value="quarterly">Quarter</option>
                <option value="yearly">Year</option>
              </Select>
            </Field>
          )}
          <Field label="Why" hint="Shown here and in the activity log"><Input name="note" defaultValue={custom.note ?? ""} placeholder="e.g. 15% off on yearly payment" /></Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save price"}</Button>
          {isCustom && <Button type="button" variant="secondary" disabled={busy} onClick={reset}>Use the plan&apos;s price</Button>}
          <span className="text-[12px] text-ink-soft">Each payment suggests this amount and adds this period. Changing the company to another plan goes back to that plan&apos;s price.</span>
        </div>
      </form>
    </Box>
  );
}
