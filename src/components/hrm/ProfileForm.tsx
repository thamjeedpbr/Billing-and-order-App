"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveStaffProfile } from "@/lib/services/hrm-actions";
import { Alert, Button, Card, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { PhoneInput } from "@/components/phone/PhoneInput";
import { EMPLOYMENT_LABELS, STATUS_LABELS } from "@/lib/hrm-labels";
import type { EmploymentType, StaffStatus } from "@/lib/db/schema/hrm";

type Opt = { id: number; name: string };
type Profile = Record<string, unknown> | null;
const EMPLOYMENT = Object.keys(EMPLOYMENT_LABELS) as EmploymentType[];
const STATUSES = Object.keys(STATUS_LABELS) as StaffStatus[];
const LEAVING = new Set<string>(["resigned", "terminated", "absconded"]);

/** docs/32 §3 — the HR side of a person: job, dates, status, personal, emergency contact, bank (with hrm.pay_details). */
export function ProfileForm({ userId, name, profile, designation, department, defaultLocationId, designations, departments, locations, countries, payDetails, plModules = [] }: {
  userId: number; name: string; profile: Profile; designation: string | null; department: string | null; defaultLocationId: number | null;
  designations: Opt[]; departments: Opt[]; locations: Opt[]; countries: Array<{ code: string; name: string }>; payDetails: boolean;
  /** the modules switched on (Profit & loss › By module); the choice shows when there is more than the shop */
  plModules?: Array<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const v = (k: string) => (profile?.[k] == null ? "" : String(profile[k]));
  const [status, setStatus] = useState(v("status") || "active");
  const back = `/staff/${userId}`;
  useEffect(() => { if (err && !err.fieldErrors) toast(err.message, "error"); }, [err]);
  const fe = (k: string) => err?.fieldErrors?.[k];

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const input = Object.fromEntries([...fd.entries()].map(([k, x]) => [k, typeof x === "string" ? x : ""]));
    start(async () => {
      const r = await saveStaffProfile({ ...input, userId } as never);
      if (r.ok) { toast(profile ? "HR profile saved" : `HR profile added · ${r.data.employeeCode}`); router.push(back); router.refresh(); }
      else setErr(r.error);
    });
  }

  return (
    <form onSubmit={submit} data-hotkey-form className="contents">
      <EditorLayout backHref={back} title={profile ? "Edit HR profile" : "Add HR profile"} subtitle={name} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Status">
            <Field label="Status" error={fe("status")}>
              <Select name="status" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}</Select>
            </Field>
            {LEAVING.has(status) && <>
              <Field label="Left on" required error={fe("leftOn")}><Input type="date" name="leftOn" defaultValue={v("leftOn")} /></Field>
              <Field label="Reason"><Input name="leavingReason" defaultValue={v("leavingReason")} /></Field>
              {!LEAVING.has(v("status")) && <p className="text-[11.5px] text-ink-soft">Saving switches them off: they leave the staff pickers and can&apos;t sign in. Their history and papers stay.</p>}
            </>}
          </SideSection>
          <SideSection title="Notes">
            <Textarea name="notes" rows={4} defaultValue={v("notes")} placeholder="Anything HR should know" />
          </SideSection>
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href={back} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Save"}</Button></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="flex flex-col gap-3">
          <Card className="flex flex-col gap-3">
            <h2>Job</h2>
            <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
              <Field label="Employee code" hint={profile ? undefined : "Blank = next number (EMP-0001…)"} error={fe("employeeCode")}><Input name="employeeCode" defaultValue={v("employeeCode")} className="font-mono" /></Field>
              <Field label="Designation" hint="Pick or type a new one" error={fe("designation")}><Input name="designation" list="hr-designations" defaultValue={designation ?? ""} autoFocus /></Field>
              <Field label="Department" error={fe("department")}><Input name="department" list="hr-departments" defaultValue={department ?? ""} /></Field>
            </div>
            <datalist id="hr-designations">{designations.map((d) => <option key={d.id} value={d.name} />)}</datalist>
            <datalist id="hr-departments">{departments.map((d) => <option key={d.id} value={d.name} />)}</datalist>
            <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
              <Field label="Type" error={fe("employmentType")}><Select name="employmentType" defaultValue={v("employmentType") || "permanent"}>{EMPLOYMENT.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABELS[t]}</option>)}</Select></Field>
              <Field label="Works at" error={fe("locationId")}><Select name="locationId" defaultValue={v("locationId") || (defaultLocationId ? String(defaultLocationId) : "")}><option value="">—</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
              <Field label="Joined on" error={fe("joinedOn")}><Input type="date" name="joinedOn" defaultValue={v("joinedOn")} /></Field>
            </div>
            {plModules.length > 1 && (
              <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
                <Field label="Counts under" hint="Profit & loss by module: their pay is a cost of this module" error={fe("plModule")}>
                  <Select name="plModule" defaultValue={v("plModule")}><option value="">Whole business (shared)</option>{plModules.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</Select>
                </Field>
              </div>
            )}
            <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
              <Field label="Probation ends" hint="Alert 30 days before" error={fe("probationEndsOn")}><Input type="date" name="probationEndsOn" defaultValue={v("probationEndsOn")} /></Field>
              <Field label="Contract ends" hint="Alert 30 days before" error={fe("contractEndsOn")}><Input type="date" name="contractEndsOn" defaultValue={v("contractEndsOn")} /></Field>
            </div>
          </Card>
          <Card className="flex flex-col gap-3">
            <h2>Personal</h2>
            <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
              <Field label="Date of birth" error={fe("dateOfBirth")}><Input type="date" name="dateOfBirth" defaultValue={v("dateOfBirth")} /></Field>
              <Field label="Gender"><Select name="gender" defaultValue={v("gender")}><option value="">—</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></Select></Field>
              <Field label="Nationality"><Select name="nationality" defaultValue={v("nationality")}><option value="">—</option>{countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</Select></Field>
            </div>
            <Field label="Address"><Textarea name="address" rows={2} defaultValue={v("address")} /></Field>
            <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
              <Field label="Emergency contact"><Input name="emergencyName" defaultValue={v("emergencyName")} placeholder="Name and relation" /></Field>
              <Field label="Emergency phone" error={fe("emergencyPhone")}><PhoneInput name="emergencyPhone" defaultValue={v("emergencyPhone")} /></Field>
            </div>
          </Card>
          {payDetails && (
            <Card className="flex flex-col gap-3">
              <h2>Bank (for salary)</h2>
              <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                <Field label="Bank"><Input name="bankName" defaultValue={v("bankName")} /></Field>
                <Field label="Account name"><Input name="bankAccountName" defaultValue={v("bankAccountName")} /></Field>
              </div>
              <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                <Field label="Account number"><Input name="bankAccountNo" defaultValue={v("bankAccountNo")} className="font-mono" /></Field>
                <Field label="IBAN"><Input name="bankIban" defaultValue={v("bankIban")} className="font-mono" /></Field>
                <Field label="IFSC" hint="India"><Input name="bankIfsc" defaultValue={v("bankIfsc")} className="font-mono" /></Field>
                <Field label="Bank routing code" hint="UAE WPS: their bank's 9-digit agent code"><Input name="bankRouting" defaultValue={v("bankRouting")} className="font-mono" /></Field>
              </div>
            </Card>
          )}
        </div>
      </EditorLayout>
    </form>
  );
}
