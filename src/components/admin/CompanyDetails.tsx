"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Box, Pill } from "@/components/admin/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { showPhone } from "@/lib/phone-core";
import { saveCompanyDetails } from "@/lib/services/platform";
import type { CompanyDetails as Details } from "@/lib/platform/company-details";

type Pc = { id: number; name: string | null; node: string | null; revoked: boolean; lastSeen: string | null; v: number | null };
type Country = { id: number; label: string; code: string; dialCode: string };

/**
 * docs/39 §12.6 (V2): an offline company's registered details, kept here and sent to its PCs inside the licence.
 * Overview box with the details and which version each PC has; Edit raises the version.
 */
export function CompanyDetails({ businessId, details, countryId, countries, taxLabel, pcs }: {
  businessId: number; details: Details | null; countryId: number | null; countries: Country[]; taxLabel: string; pcs: Pc[];
}) {
  const [open, setOpen] = useState(false);
  const country = countries.find((c) => c.id === countryId);
  const live = pcs.filter((p) => !p.revoked);
  const row = (label: string, value: React.ReactNode) => (
    <div className="min-w-0"><dt className="text-[12px] text-ink-soft">{label}</dt><dd className="truncate">{value || "—"}</dd></div>
  );
  return (
    <Box title={<span className="flex items-center gap-2">Company details <span className="text-[12px] font-normal text-ink-soft">· sent to its PCs</span>
      <button type="button" onClick={() => setOpen(true)} className="ml-auto h-7 rounded-md border border-line bg-white px-2.5 text-[12.5px] font-semibold hover:bg-zebra">Edit</button></span>} pad>
      {details ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13.5px]">
          {row("Business name", details.name)}
          {row("Country", country?.label ?? details.country)}
          {row(taxLabel, details.taxNumber)}
          {row("First shop", [details.shopName, details.state ? `${details.state}${details.stateCode ? ` (${details.stateCode})` : ""}` : null].filter(Boolean).join(" · "))}
          {row("Address", details.address)}
          {row("Phone", details.phone && showPhone(details.phone, { dialCode: country?.dialCode ?? "91" }))}
          <div className="col-span-2 min-w-0">{row("Owner", `${details.ownerName} · ${details.ownerEmail}`)}</div>
        </dl>
      ) : <p className="text-[13px] text-ink-soft">No details yet — its PCs ask the owner at first start. Add them here so the PCs take them from Quikpair.</p>}
      {live.length > 0 && (
        <div className="mt-3 border-t border-line pt-2.5">
          <p className="mb-1.5 text-[12px] text-ink-soft">On its PCs</p>
          <ul className="flex flex-col gap-1 text-[13px]">
            {live.map((p) => (
              <li key={p.id} className="flex items-center gap-2">
                <span className="truncate">{[p.node, p.name].filter(Boolean).join(" · ") || `PC ${p.id}`}</span>
                <span className="ml-auto">{p.v == null ? <Pill tone="grey">Not sent yet</Pill> : details && p.v >= details.v ? <Pill tone="blue">Version {p.v}</Pill> : <Pill tone="redsoft">Version {p.v}</Pill>}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] text-ink-soft">A PC takes a change at its next check (every hour while online) or on Company › Sync company details.</p>
        </div>
      )}
      {open && <EditDetails businessId={businessId} details={details} countryId={countryId} countries={countries} taxLabel={taxLabel} locked={pcs.length > 0} onClose={() => setOpen(false)} />}
    </Box>
  );
}

function EditDetails({ businessId, details, countryId, countries, taxLabel, locked, onClose }: {
  businessId: number; details: Details | null; countryId: number | null; countries: Country[]; taxLabel: string; locked: boolean; onClose: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [cid, setCid] = useState(String(countryId ?? countries[0]?.id ?? ""));
  const india = countries.find((c) => String(c.id) === cid)?.code === "IN";
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    start(async () => {
      const r = await saveCompanyDetails({ ...f, businessId, countryId: cid });
      if (!r.ok) { setErrors(Object.fromEntries(Object.entries(r.error.fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? ""]))); toast(r.error.message, "error"); return; }
      toast(`Saved — version ${r.data.v}. Its PCs take it at their next check.`);
      onClose();
      router.refresh();
    });
  };
  const input = "h-9 w-full rounded-lg border border-line bg-white px-2.5 text-[14px]";
  const field = (name: string, label: string, value: string | null | undefined, extra?: { span?: boolean; type?: string }) => (
    <label className={`flex flex-col gap-1 text-[12.5px] text-ink-soft ${extra?.span ? "col-span-2" : ""}`}>{label}
      <input name={name} type={extra?.type ?? "text"} defaultValue={value ?? ""} className={input} />
      {errors[name] && <span className="text-stop">{errors[name]}</span>}
    </label>
  );
  return (
    <Modal title={`Company details${details ? ` · version ${details.v}` : ""}`} onClose={onClose} width="w-[600px]">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          {field("name", "Business name", details?.name, { span: true })}
          <label className="flex flex-col gap-1 text-[12.5px] text-ink-soft">Country{locked && <span className="text-[11.5px]">🔒 a PC is activated</span>}
            <select value={cid} onChange={(e) => setCid(e.target.value)} disabled={locked} className={input}>
              {countries.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            {errors.countryId && <span className="text-stop">{errors.countryId}</span>}
          </label>
          {field("taxNumber", india ? "GSTIN" : taxLabel, details?.taxNumber)}
          {field("shopName", "First shop name", details?.shopName)}
          {field("phone", "Phone", details?.phone)}
          {field("address", "Address", details?.address, { span: true })}
          {india && <>{field("state", "State", details?.state)}{field("stateCode", "State code", details?.stateCode)}</>}
          {field("ownerName", "Owner name", details?.ownerName)}
          {field("ownerEmail", "Owner email", details?.ownerEmail, { type: "email" })}
        </div>
        <p className="text-[12.5px] text-ink-soft">Its PCs take this at their next check — every hour while online, or Company › Sync company details.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-line bg-white px-3.5 text-[14px] font-semibold">Cancel</button>
          <button disabled={pending} className="h-9 rounded-lg bg-brand px-3.5 text-[14px] font-semibold text-white disabled:opacity-60">{pending ? "Saving…" : "Save — send to its PCs"}</button>
        </div>
      </form>
    </Modal>
  );
}
