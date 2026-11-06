"use client";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { contactFormAction, findByMobileAction } from "@/lib/services/contacts";
import Link from "next/link";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";

type Opt = { value: string; label: string };
type Addr = { label: string; line1?: string | null; line2?: string | null; landmark?: string | null; city?: string | null; state?: string | null; stateCode?: string | null; country?: string | null; zipCode?: string | null } | null;
export type ContactInitial = Record<string, unknown> & { addresses?: Array<Addr & { isDefaultBilling: boolean; isDefaultShipping: boolean }> };

type Props = { id: number | null; initial: ContactInitial | null; defaultKind: "customer" | "supplier"; customerGroups: Opt[]; priceGroups: Opt[]; backTo: string };

export function ContactForm(props: Props) {
  // "Save & new" starts a blank form: remounting resets every field and the action state without a page reload.
  const [gen, setGen] = useState(0);
  return <ContactFormInner key={gen} {...props} onSavedNew={() => setGen((g) => g + 1)} />;
}

function ContactFormInner({ id, initial, defaultKind, customerGroups, priceGroups, backTo, onSavedNew }: Props & { onSavedNew: () => void }) {
  const [state, formAction, pending] = useActionState(contactFormAction.bind(null, id), null);
  const router = useRouter();
  // "Save & new" keeps the cashier on the form for the next contact (a queue of new customers on day one)
  const [saveAndNew, setSaveAndNew] = useState(false);
  useEffect(() => {
    if (!state?.ok) return;
    toast(id ? "Contact updated" : "Contact created");
    if (!id && saveAndNew) { onSavedNew(); return; }
    router.push(id ? `/contacts/${id}` : `/contacts/${state.data.id}`);
  }, [state, router, id, saveAndNew, onSavedNew]);
  // duplicate mobile = a warning with a link to the existing contact, never a block (modules/contacts.md Rules)
  const [dup, setDup] = useState<{ id: number; displayName: string; code: string | null } | null>(null);
  const checkMobile = async (mobile: string) => { const digits = mobile.replace(/\D/g, ""); if (digits.length < 6) return setDup(null); setDup(await findByMobileAction(mobile, id)); };
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const v = (k: string) => (initial?.[k] == null ? "" : String(initial[k]));
  const [entityType, setEntityType] = useState<string>(v("entityType") || "individual");
  // Primary role comes from where the user started (Customers or Suppliers); "also a …" upgrades it to "both".
  const primary = v("kind") === "both" ? defaultKind : ((v("kind") || defaultKind) as "customer" | "supplier");
  const [also, setAlso] = useState(v("kind") === "both");
  const kind = also ? "both" : primary;
  const billing = initial?.addresses?.find((a) => a.isDefaultBilling) ?? null;
  const shipping = initial?.addresses?.find((a) => a.label === "Shipping") ?? null;
  const [sameAsBilling, setSame] = useState(!shipping);
  const isCustomer = kind !== "supplier";

  return (
    <form action={formAction} data-hotkey-form className="contents">
    <EditorLayout backHref={backTo} title={id ? "Edit contact" : kind === "supplier" ? "New supplier" : "New customer"} subtitle={id ? v("displayName") || undefined : "Mobile is the only required field"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
      side={<>
        <SideSection title="Terms & money">
          {isCustomer && <div className="grid grid-cols-2 gap-2">
            <Field label="Customer group"><Select name="customerGroupId" defaultValue={v("customerGroupId")}><option value="">—</option>{customerGroups.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></Field>
            <Field label="Price group" hint="Overrides the group's price group"><Select name="priceGroupId" defaultValue={v("priceGroupId")}><option value="">—</option>{priceGroups.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></Field>
          </div>}
          <div className="grid grid-cols-3 gap-2">
            <Field label="Pay term"><Input type="number" name="payTermNumber" defaultValue={v("payTermNumber")} /></Field>
            <Field label="Unit"><Select buttons name="payTermUnit" defaultValue={v("payTermUnit")}><option value="" data-short="None">—</option><option value="days">Days</option><option value="months">Months</option></Select></Field>
            {isCustomer && <Field label="Credit limit"><Input type="number" step="any" name="creditLimit" defaultValue={v("creditLimit")} /></Field>}
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Opening balance"><Input type="number" step="any" name="openingBalance" defaultValue={v("openingBalance") || "0"} /></Field>
            <Field label="They owe / we owe"><Select buttons name="openingBalanceType" defaultValue={v("openingBalanceType") || (isCustomer ? "receivable" : "payable")}><option value="receivable">They owe us</option><option value="payable">We owe them</option></Select></Field>
            <Field label="As of"><Input type="date" name="openingDate" defaultValue={v("openingDate")} /></Field>
          </div>
          <Field label="Date of birth"><Input type="date" name="dob" defaultValue={v("dob")} /></Field>
        </SideSection>
        <SideSection title="Preferences">
          <Checkbox name="whatsappOptOut" label="Do not send WhatsApp messages" defaultChecked={Boolean(initial?.whatsappOptOut)} />
        </SideSection>
      </>}
      footer={<div className="grid grid-cols-6 gap-2"><LinkButton href={backTo} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton>{!id && <Button type="submit" variant="secondary" disabled={pending} className="col-span-2" onClick={() => setSaveAndNew(true)} title="Create and start another">Save & new</Button>}<Button type="submit" disabled={pending} hotkey="Ctrl+S" className={id ? "col-span-4" : "col-span-2"} onClick={() => setSaveAndNew(false)}>{pending ? "Saving…" : id ? "Save changes" : "Create contact"}</Button></div>}>
      {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
      <div className="grid gap-3 xl:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Who</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type"><div className="flex h-[30px] items-center gap-3"><input type="hidden" name="kind" value={kind} /><span className="font-semibold capitalize">{primary}</span><Checkbox name="_also" label={primary === "customer" ? "Also a supplier" : "Also a customer"} checked={also} onChange={(e) => setAlso(e.target.checked)} /></div></Field>
          <Field label="Entity"><Select buttons name="entityType" value={entityType} onChange={(e) => setEntityType(e.target.value)}><option value="individual">Individual</option><option value="business">Business</option></Select></Field>
        </div>
        {entityType === "business" && <Field label="Business name" required error={err?.fieldErrors?.businessName}><Input name="businessName" defaultValue={v("businessName")} /></Field>}
        <div className="grid grid-cols-[80px_1fr_1fr] gap-3">
          <Field label="Prefix"><Input name="prefix" defaultValue={v("prefix")} placeholder="Mr" /></Field>
          <Field label={entityType === "business" ? "Contact person" : "First name"} required={entityType === "individual"} error={err?.fieldErrors?.firstName}><Input name="firstName" defaultValue={v("firstName")} /></Field>
          <Field label="Last name"><Input name="lastName" defaultValue={v("lastName")} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Mobile" required error={err?.fieldErrors?.mobile} hint={dup ? undefined : "Duplicates are flagged, not blocked"}><Input name="mobile" inputMode="tel" defaultValue={v("mobile")} onBlur={(e) => void checkMobile(e.target.value)} />
            {dup && <p className="mt-1 text-[12px] text-accent-2">This number belongs to <Link href={`/contacts/${dup.id}`} className="font-semibold underline">{dup.displayName}{dup.code ? ` (${dup.code})` : ""}</Link> — open it instead of creating a second contact?</p>}</Field>
          <Field label="Alternate number"><Input name="alternateNumber" inputMode="tel" defaultValue={v("alternateNumber")} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Email" error={err?.fieldErrors?.email}><Input name="email" type="email" defaultValue={v("email")} /></Field>
          <Field label="Code" hint="Auto-generated if blank"><Input name="code" defaultValue={v("code")} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="GSTIN" error={err?.fieldErrors?.taxNumber}><Input name="taxNumber" defaultValue={v("taxNumber")} placeholder="32ABCDE1234F1Z5" /></Field>
          <Field label="GST status"><Select name="gstType" defaultValue={v("gstType") || "unregistered"}><option value="unregistered">Unregistered</option><option value="regular">Regular</option><option value="composition">Composition</option><option value="export">Export</option><option value="sez">SEZ</option></Select></Field>
        </div>
        <Field label="Notes"><Textarea name="notes" defaultValue={v("notes")} rows={2} /></Field>
      </Card>
        <Card className="flex flex-col gap-3">
          <h2 className="font-bold">Billing address</h2>
          <AddressFields prefix="billing" addr={billing} />
          <Checkbox name="shipping.sameAsBilling" label="Shipping address same as billing" checked={sameAsBilling} onChange={(e) => setSame(e.target.checked)} />
          {!sameAsBilling && <><h2 className="font-bold">Shipping / delivery address</h2><AddressFields prefix="shipping" addr={shipping} /></>}
        </Card>
      </div>
    </EditorLayout>
    </form>
  );
}

function AddressFields({ prefix, addr }: { prefix: string; addr: Addr }) {
  const g = (k: string) => (addr && (addr as Record<string, unknown>)[k] ? String((addr as Record<string, unknown>)[k]) : "");
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="col-span-2"><Field label="Address line 1"><Input name={`${prefix}.line1`} defaultValue={g("line1")} /></Field></div>
      <div className="col-span-2"><Field label="Address line 2 / landmark"><Input name={`${prefix}.line2`} defaultValue={g("line2")} /></Field></div>
      <Field label="City"><Input name={`${prefix}.city`} defaultValue={g("city")} /></Field>
      <Field label="PIN code"><Input name={`${prefix}.zipCode`} defaultValue={g("zipCode")} inputMode="numeric" /></Field>
      <Field label="State"><Input name={`${prefix}.state`} defaultValue={g("state") || "Kerala"} /></Field>
      <Field label="GST state code" hint="Kerala = 32; used for intra/inter-state tax"><Input name={`${prefix}.stateCode`} defaultValue={g("stateCode") || "32"} /></Field>
    </div>
  );
}
