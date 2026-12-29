"use client";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box } from "@/components/admin/ui";
import { setCompanyLocations } from "@/lib/services/platform";

/**
 * Super admin › business › Plan: how many locations this company may have (docs/19 §14). Blank = what its plan gives.
 * `used` is null when it can't be counted here (its data is on its PCs, or its database can't be read).
 */
export function CompanyLocations({ businessId, planName, planLimit, own, used, offline }: {
  businessId: number; planName: string | null; planLimit: number; own: number | null; used: number | null; offline: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (!planName) return (
    <Box title="Locations" pad><p className="pt-1 text-[13px] text-ink-soft">This company can have {planLimit} locations. Put it on a plan to allow more.</p></Box>
  );

  const limit = own ?? planLimit;
  const save = async (max: FormDataEntryValue | null) => {
    setBusy(true);
    const r = await setCompanyLocations({ businessId, max });
    setBusy(false);
    if (r.ok) toast(`This company can now have ${r.data.limit} location${r.data.limit === 1 ? "" : "s"}`); else toast(r.error.message, "error");
  };

  return (
    <Box title={<>Locations <span className="text-[12.5px] font-normal text-ink-soft">{used == null ? `up to ${limit}` : `${used} of ${limit} used`}</span></>} pad>
      <form key={own ?? "plan"} action={(fd) => save(fd.get("max"))} className="flex flex-col gap-2 pt-1">
        <Field label="Locations allowed" hint={`Blank = ${planLimit} (${planName} plan)`}><Input name="max" inputMode="numeric" defaultValue={own ?? ""} placeholder={String(planLimit)} className="!w-32" /></Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save locations"}</Button>
          {own != null && <Button type="button" variant="secondary" disabled={busy} onClick={() => save(null)}>Use the plan&apos;s number</Button>}
          <span className="text-[12px] text-ink-soft">
            {used != null && used > limit ? "It already has more than this: those stay, but it can't add another." : "The company can't add a location past this number."}
            {offline && " Its PCs get a change the next time they check their licence online."}
          </span>
        </div>
      </form>
    </Box>
  );
}
