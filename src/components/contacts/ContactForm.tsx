"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { contactFormAction, findByMobileAction } from "@/lib/services/contacts";
import Link from "next/link";
import { Alert, Button, Card, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideMore } from "@/components/ui/EditorLayout";
import { PhoneInput } from "@/components/phone/PhoneInput";
import { useTaxWords } from "@/components/phone/CountryContext";
import { LocationField } from "@/components/lanes/LocationPicker";
import { einvScope } from "@/lib/uae/scope";
import { EMIRATES, emirateOf } from "@/lib/uae/emirates";
import { AE_ID_TYPES, authorityLabel } from "@/lib/uae/legal-id";

type Opt = { value: string; label: string };
type Addr = { label: string; line1?: string | null; line2?: string | null; buildingNo?: string | null; district?: string | null; additionalNo?: string | null; landmark?: string | null; city?: string | null; state?: string | null; stateCode?: string | null; country?: string | null; zipCode?: string | null; latitude?: string | null; longitude?: string | null } | null;
export type ContactInitial = Record<string, unknown> & { addresses?: Array<Addr & { isDefaultBilling: boolean; isDefaultShipping: boolean; source?: string }> };
type Kind = "customer" | "supplier" | "both";

type Props = { id: number | null; initial: ContactInitial | null; defaultKind: "customer" | "supplier"; customerGroups: Opt[]; priceGroups: Opt[]; backTo: string; /** contact.customer.set_price_group */ canSetPriceGroup?: boolean };

/**
 * Add / edit a customer or supplier (docs/mockups/simple-everyday.html, mock-up 5). Name and mobile are all that is
 * asked up front; address, GST, credit and the rest sit in folded sections at the side. Every field stays in the form
 * while its section is folded, and a section opens by itself when it already holds something or has a mistake in it.
 */
export function ContactForm(props: Props) {
  // "Save and add another" starts a blank form: remounting resets every field and the action state without a page reload.
  const [gen, setGen] = useState(0);
  return <ContactFormInner key={gen} {...props} onSavedNew={() => setGen((g) => g + 1)} />;
}

function ContactFormInner({ id, initial, defaultKind, customerGroups, priceGroups, backTo, canSetPriceGroup = false, onSavedNew }: Props & { onSavedNew: () => void }) {
  const [state, formAction, pending] = useActionState(contactFormAction.bind(null, id), null);
  const router = useRouter();
  const tw = useTaxWords();
  const v = (k: string) => (initial?.[k] == null ? "" : String(initial[k]));
  const [kind, setKind] = useState<Kind>(() => (["customer", "supplier", "both"].includes(v("kind")) ? (v("kind") as Kind) : defaultKind));
  const noun = kind === "supplier" ? "supplier" : kind === "both" ? "customer and supplier" : "customer";
  // "Save and add another" keeps the user on the form for the next one (a queue of new customers on day one)
  const [saveAndNew, setSaveAndNew] = useState(false);
  useEffect(() => {
    if (!state?.ok) return;
    toast(kind === "supplier" ? "Supplier saved" : "Customer saved");
    if (!id && saveAndNew) { onSavedNew(); return; }
    router.push(id ? `/contacts/${id}` : `/contacts/${state.data.id}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per save result
  }, [state]);
  // a mobile number that is already saved = a warning with a link to that contact, never a block (modules/contacts.md Rules)
  const [dup, setDup] = useState<{ id: number; displayName: string; code: string | null } | null>(null);
  const checkMobile = async (mobile: string) => { const digits = mobile.replace(/\D/g, ""); if (digits.length < 6) return setDup(null); setDup(await findByMobileAction(mobile, id)); };
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const fe = err?.fieldErrors ?? {};
  const bad = (...keys: string[]) => Object.keys(fe).some((k) => keys.some((p) => k === p || k.startsWith(`${p}.`)));

  const [entityType, setEntityType] = useState<string>(v("entityType") || "individual");
  const business = entityType === "business";
  // UAE (docs/37 §1.4): person or business up front — a VAT-registered business needs its TRN, and it decides the e-invoice
  const uae = tw.uae;
  const [trn, setTrn] = useState(v("taxNumber"));
  const [gst, setGst] = useState(v("gstType") || (business ? "regular" : "unregistered"));
  const [idType, setIdType] = useState(v("buyerIdScheme"));
  const pickEntity = (e: string) => { setEntityType(e); if (e === "business" && !id && gst === "unregistered" && !trn) setGst("regular"); };
  const scope = einvScope({ isDefault: Boolean(initial?.isDefault), entityType, taxNumber: trn, gstType: business ? gst : gst === "export" ? "export" : "unregistered", einvExcluded: false });
  // the form edits its own billing / shipping rows; addresses saved in the shop front (source online) aren't its to change
  const own = initial?.addresses?.filter((a) => a.source !== "online");
  const billing = own?.find((a) => a.isDefaultBilling) ?? null;
  const shipping = own?.find((a) => a.label === "Shipping") ?? null;
  const [sameAsBilling, setSame] = useState(!shipping);
  // The pin a rep set on a round lives on one of these rows; the form shows it and saves it back on billing.
  const pinned = own?.find((a) => a.latitude != null && a.longitude != null);
  const pin = pinned ? { lat: Number(pinned.latitude), lng: Number(pinned.longitude) } : null;
  const isCustomer = kind !== "supplier";
  // old balance: a customer usually owes us, a supplier is usually owed — follows the choice until the user picks one
  const [owedSide, setOwedSide] = useState(v("openingBalanceType"));
  const side = owedSide || (isCustomer ? "receivable" : "payable");

  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
    <input type="hidden" name="kind" value={kind} />
    <EditorLayout backHref={backTo} title={id ? `Edit ${noun}` : `Add ${noun}`} subtitle={id ? v("displayName") || undefined : "Name and mobile number are enough. The rest can be added later."} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
      side={<>
        <SideMore title="Address" summary={`Street, city, ${tw.india ? "PIN code" : tw.uae ? "emirate" : "postcode"}, map pin, delivery address`} defaultOpen={!!(billing?.line1 || billing?.city || pin)} forceOpen={bad("billing", "shipping")}>
          <AddressFields prefix="billing" addr={billing} fe={fe} abroad={gst === "export"} />
          <LocationField prefix="billing" initial={pin} />
          {fe["billing.latitude"] && <p className="text-[12.5px] text-red-700">{fe["billing.latitude"]}</p>}
          <Checkbox name="shipping.sameAsBilling" label="Deliver to the same address" checked={sameAsBilling} onChange={(e) => setSame(e.target.checked)} />
          {!sameAsBilling && <><span className="text-[13.5px] font-semibold">Delivery address</span><AddressFields prefix="shipping" addr={shipping} fe={fe} abroad={gst === "export"} /></>}
        </SideMore>
        {!uae && <SideMore title={`${tw.tax} details`} summary={`${tw.tax} number, for tax invoices`} defaultOpen={!!(v("taxNumber") || v("buyerId"))} forceOpen={bad("taxNumber", "gstType", "buyerId", "buyerIdScheme")}>
          <Field label={tw.india ? "GST number (GSTIN)" : `${tw.tax} number (${tw.number})`} error={fe.taxNumber}><Input name="taxNumber" defaultValue={v("taxNumber")} placeholder={tw.india ? "32ABCDE1234F1Z5" : undefined} /></Field>
          <Field label={`${tw.tax} registration`} hint={tw.zatca ? "Abroad = a B2B export invoice, zero-rated" : undefined}>{tw.india
            ? <Select name="gstType" defaultValue={v("gstType") || "unregistered"}><option value="unregistered">Not registered</option><option value="regular">Regular</option><option value="composition">Composition</option><option value="export">Export</option><option value="sez">SEZ</option></Select>
            // VAT: registered / not, or abroad (zero-rated export). Composition and SEZ are India's; a contact already on one keeps it.
            : <Select name="gstType" defaultValue={v("gstType") || "unregistered"}><option value="unregistered">Not registered</option><option value="regular">Registered</option><option value="export">Abroad (export, zero-rated)</option>{["composition", "sez"].includes(v("gstType")) && <option value={v("gstType")}>{v("gstType")}</option>}</Select>}
          </Field>
          {tw.zatca && <>
            {/* ZATCA (docs/36 C3): a business with a CR or other ID but no VAT number still gets a B2B tax invoice */}
            <div className="grid grid-cols-2 gap-2">
              <Field label="Other ID for tax invoices" error={fe.buyerIdScheme}><Select name="buyerIdScheme" defaultValue={v("buyerIdScheme")}><option value="">None</option>{BUYER_IDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
              <Field label="ID number" error={fe.buyerId}><Input name="buyerId" defaultValue={v("buyerId")} /></Field>
            </div>
            <p className="-mt-1 text-[12.5px] text-ink-soft">VAT number → B2B tax invoice. A business with a CR or other ID → B2B tax invoice too. Abroad → B2B export invoice. Everyone else → simplified invoice.</p>
          </>}
        </SideMore>}
        <SideMore title="Credit and old balance" summary={isCustomer ? "Credit limit, time to pay, what they already owe" : "Time to pay, what you already owe them"}
          defaultOpen={!!(v("creditLimit") || v("payTermNumber") || Number(v("openingBalance")) || v("customerGroupId"))} forceOpen={bad("creditLimit", "payTermNumber", "payTermUnit", "openingBalance", "openingDate", "customerGroupId")}>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Old balance" hint="From before you started here"><Input type="number" step="any" name="openingBalance" defaultValue={v("openingBalance") || "0"} /></Field>
            <Field label="Who owes"><Select name="openingBalanceType" value={side} onChange={(e) => setOwedSide(e.target.value)}><option value="receivable">They owe us</option><option value="payable">We owe them</option></Select></Field>
            <Field label="As of"><Input type="date" name="openingDate" defaultValue={v("openingDate")} /></Field>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Time to pay"><Input type="number" name="payTermNumber" defaultValue={v("payTermNumber")} placeholder="30" /></Field>
            <Field label="Counted in"><Select name="payTermUnit" defaultValue={v("payTermUnit")}><option value="">Not set</option><option value="days">Days</option><option value="months">Months</option></Select></Field>
            {isCustomer && <Field label="Credit limit" error={fe.creditLimit}><Input type="number" step="any" name="creditLimit" defaultValue={v("creditLimit")} /></Field>}
          </div>
          {isCustomer && <p className="-mt-1 text-[12.5px] text-ink-soft">The credit limit is the most they can owe at one time.</p>}
          {isCustomer && customerGroups.length > 0 && <div className="grid grid-cols-2 gap-2">
            <Field label="Customer group"><Select name="customerGroupId" defaultValue={v("customerGroupId")}><option value="">None</option>{customerGroups.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></Field>
          </div>}
        </SideMore>
        <SideMore title="Other details" summary="Person or business, email, second number, notes"
          defaultOpen={business || !!(v("lastName") || v("email") || v("alternateNumber") || v("notes") || v("prefix") || v("dob"))} forceOpen={bad("email", "lastName", "code", "alternateNumber", "dob", "notes") || (business && bad("firstName"))}>
          {!uae && <Field label="They are"><Select buttons name="entityType" value={entityType} onChange={(e) => setEntityType(e.target.value)}><option value="individual">A person</option><option value="business">A business</option></Select></Field>}
          {business
            ? <Field label="Contact person" error={fe.firstName}><Input name="firstName" defaultValue={v("firstName")} /></Field>
            : <div className="grid grid-cols-[84px_1fr] gap-2">
                <Field label="Title"><Input name="prefix" defaultValue={v("prefix")} placeholder="Mr" /></Field>
                <Field label="Last name"><Input name="lastName" defaultValue={v("lastName")} /></Field>
              </div>}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Second number" error={fe.alternateNumber}><PhoneInput name="alternateNumber" defaultValue={v("alternateNumber")} /></Field>
            <Field label="Email" error={fe.email}><Input name="email" type="email" defaultValue={v("email")} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Code" hint="Made for you if left empty"><Input name="code" defaultValue={v("code")} /></Field>
            <Field label="Date of birth"><Input type="date" name="dob" defaultValue={v("dob")} /></Field>
          </div>
          <Field label="Notes"><Textarea name="notes" defaultValue={v("notes")} rows={2} /></Field>
          <Checkbox name="whatsappOptOut" label="Do not send WhatsApp messages" defaultChecked={Boolean(initial?.whatsappOptOut)} />
        </SideMore>
      </>}
      footer={<div className="flex flex-col gap-2">
        <Button type="submit" variant="money" disabled={pending} hotkey="Ctrl+S" className="!h-[50px] w-full !text-[16px]" onClick={() => setSaveAndNew(false)}>{pending && !saveAndNew ? "Saving" : id ? "Save changes" : kind === "both" ? "Save" : `Save ${noun}`}</Button>
        <div className={`grid gap-2 ${id ? "grid-cols-1" : "grid-cols-2"}`}>
          {!id && <Button type="submit" variant="secondary" disabled={pending} onClick={() => setSaveAndNew(true)}>{pending && saveAndNew ? "Saving" : "Save and add another"}</Button>}
          <LinkButton href={backTo} variant="ghost" hotkey="Esc" data-hotkey="cancel">Cancel</LinkButton>
        </div>
      </div>}>
      {err && <div className="mb-3 max-w-[640px]"><Alert>{err.message}</Alert></div>}
      <Card className="flex max-w-[640px] flex-col gap-3">
        <Field label={business ? "Business name" : "Name"} required error={business ? fe.businessName : fe.firstName}>
          <Input key={business ? "b" : "p"} name={business ? "businessName" : "firstName"} defaultValue={business ? v("businessName") : v("firstName")} autoFocus={!id} placeholder={business ? "Hotel Paragon" : "Anitha Menon"} className="!h-11 text-[16px]" />
        </Field>
        <Field label="Mobile number" required error={fe.mobile}>
          <PhoneInput name="mobile" defaultValue={v("mobile")} required onPhoneBlur={(m) => void checkMobile(m)} className="!h-11 text-[16px]" />
          {dup && <p className="mt-1 text-[13px] text-accent-2">This number is already saved for <Link href={`/contacts/${dup.id}`} className="font-semibold underline">{dup.displayName}{dup.code ? ` (${dup.code})` : ""}</Link>. Open that one instead of making a second.</p>}
        </Field>
        {isCustomer && priceGroups.length > 0 && <Field label="Price group" error={fe.priceGroupId} hint={canSetPriceGroup ? "For products and repair charges. Used instead of the customer group's prices" : "You can't change this. Ask someone with the permission"}>
          <Select name="priceGroupId" defaultValue={v("priceGroupId")} disabled={!canSetPriceGroup}><option value="">Normal prices</option>{priceGroups.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>
        </Field>}
        <div>
          <span className="mb-1 block text-[13.5px] font-medium text-ink-soft">They are a</span>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Customer or supplier">
            <Choice on={kind === "customer"} onClick={() => setKind("customer")}>Customer</Choice>
            <Choice on={kind === "supplier"} onClick={() => setKind("supplier")}>Supplier</Choice>
            <Choice on={kind === "both"} onClick={() => setKind("both")}>Both</Choice>
          </div>
          <p className="mt-1.5 text-[12.5px] text-ink-soft">{kind === "customer" ? "You sell to them." : kind === "supplier" ? "You buy from them." : "You sell to them and buy from them."}</p>
        </div>
        {uae && (
          <div className="flex flex-col gap-2.5">
            <input type="hidden" name="entityType" value={entityType} />
            <div>
              <span className="mb-1 block text-[13.5px] font-medium text-ink-soft">Person or business</span>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Person or business">
                <Choice on={!business} onClick={() => pickEntity("individual")}>A person</Choice>
                <Choice on={business} onClick={() => pickEntity("business")}>A business</Choice>
              </div>
            </div>
            {business ? <>
              <div className="grid grid-cols-2 gap-2">
                <Field label="VAT registration" error={fe.gstType}>
                  <Select name="gstType" value={gst} onChange={(e) => setGst(e.target.value)}>
                    <option value="regular">VAT-registered</option><option value="unregistered">Not VAT-registered</option><option value="export">Abroad (export)</option>
                  </Select>
                </Field>
                <Field label="TRN" required={gst === "regular"} error={fe.taxNumber} hint={gst === "regular" ? "15 digits starting with 100" : "Leave empty if they have none"}>
                  <Input name="taxNumber" value={trn} onChange={(e) => setTrn(e.target.value)} inputMode="numeric" placeholder="100123456700003" />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Business ID" error={fe.buyerIdScheme} hint={gst === "unregistered" ? "Needed for the e-invoice" : "For the e-invoice"}>
                  <Select name="buyerIdScheme" value={idType} onChange={(e) => setIdType(e.target.value)}><option value="">None</option>{Object.entries(AE_ID_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
                </Field>
                {idType && <Field label="Number" required error={fe.buyerId}><Input name="buyerId" defaultValue={v("buyerId")} /></Field>}
                {authorityLabel(idType) ? <div className="col-span-2"><Field label={authorityLabel(idType)!} required error={fe.buyerIdAuthority} hint={idType === "PAS" ? "2 letters, e.g. IN" : "e.g. Dubai Economy and Tourism"}><Input name="buyerIdAuthority" defaultValue={v("buyerIdAuthority")} /></Field></div>
                  : <input type="hidden" name="buyerIdAuthority" value="" />}
              </div>
              <Checkbox name="einvExcluded" label="In our own VAT tax group (no e-invoice until 2029)" defaultChecked={Boolean(initial?.einvExcluded)} />
            </> : <>
              <input type="hidden" name="gstType" value={gst === "export" ? "export" : "unregistered"} />
              <Field label="TRN (optional)" error={fe.taxNumber} hint="Only if they are VAT-registered — then they get an e-invoice">
                <Input name="taxNumber" value={trn} onChange={(e) => setTrn(e.target.value)} inputMode="numeric" />
              </Field>
            </>}
            {kind !== "supplier" && <p className="text-[12.5px] text-ink-soft">E-invoice: <b className={scope.send ? "text-accent-2" : "text-ink"}>{scope.label}</b></p>}
          </div>
        )}
      </Card>
    </EditorLayout>
    </form>
  );
}

/** ZATCA's buyer ID schemes (services/zatca.ts BUYER_ID_SCHEMES — that file is server-only). */
const BUYER_IDS: Array<[string, string]> = [["CRN", "CR number"], ["NAT", "National ID"], ["IQA", "Iqama"], ["PAS", "Passport"], ["GCC", "GCC ID"], ["MOM", "MOMRAH licence"], ["MLS", "MHRSD licence"], ["700", "700 number"], ["SAG", "MISA licence"], ["OTH", "Other ID"]];

function AddressFields({ prefix, addr, fe = {}, abroad = false }: { prefix: string; addr: Addr; fe?: Record<string, string[]>; abroad?: boolean }) {
  const g = (k: string) => (addr && (addr as Record<string, unknown>)[k] ? String((addr as Record<string, unknown>)[k]) : "");
  const { india, zatca, uae } = useTaxWords();
  if (zatca) return <SaudiAddressFields prefix={prefix} g={g} fe={fe} />;
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="col-span-2"><Field label="Address"><Input name={`${prefix}.line1`} defaultValue={g("line1")} placeholder="Building, street" /></Field></div>
      <div className="col-span-2"><Field label="Area or landmark"><Input name={`${prefix}.line2`} defaultValue={g("line2")} /></Field></div>
      <Field label="City"><Input name={`${prefix}.city`} defaultValue={g("city")} /></Field>
      <Field label={india ? "PIN code" : "Postcode"}><Input name={`${prefix}.zipCode`} defaultValue={g("zipCode")} inputMode={india ? "numeric" : undefined} /></Field>
      {/* UAE: an e-invoice needs one of the seven emirates, or abroad the region and country (docs/37 U1); a saved text that is no emirate stays to pick from */}
      {uae && !abroad ? <Field label="Emirate"><Select name={`${prefix}.state`} defaultValue={emirateOf(g("state"))?.name ?? g("state")}>
        <option value="">— choose —</option>{EMIRATES.map((e) => <option key={e.code} value={e.name}>{e.name}</option>)}{g("state") && !emirateOf(g("state")) && <option value={g("state")}>{g("state")}</option>}
      </Select></Field>
        : <Field label={india ? "State" : uae ? "State or region" : "State / emirate / region"}><Input name={`${prefix}.state`} defaultValue={g("state") || (india ? "Kerala" : "")} /></Field>}
      {uae && (abroad ? <Field label="Country" hint="e.g. Oman or OM"><Input name={`${prefix}.country`} defaultValue={g("country")} /></Field> : <input type="hidden" name={`${prefix}.country`} value={g("country")} />)}
      {/* GST place of supply needs the state code; outside GST it is kept as it was, unseen */}
      {india ? <Field label="GST state code" hint="Kerala is 32"><Input name={`${prefix}.stateCode`} defaultValue={g("stateCode") || "32"} /></Field> : <input type="hidden" name={`${prefix}.stateCode`} value={g("stateCode")} />}
    </div>
  );
}

/**
 * Saudi national address (ZATCA, docs/mockups/zatca-phase-a.html §1): what a B2B tax invoice needs — street, 4-digit
 * building number, district, city, 5-digit postal code; additional number and unit optional. Country only for a
 * customer abroad (empty = Saudi Arabia).
 */
function SaudiAddressFields({ prefix, g, fe }: { prefix: string; g: (k: string) => string; fe: Record<string, string[]> }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="col-span-2"><Field label="Street"><Input name={`${prefix}.line1`} defaultValue={g("line1")} placeholder="Prince Sultan Road" /></Field></div>
      <Field label="Building number" hint="4 digits" error={fe[`${prefix}.buildingNo`]}><Input name={`${prefix}.buildingNo`} defaultValue={g("buildingNo")} inputMode="numeric" maxLength={4} /></Field>
      <Field label="Additional number" hint="4 digits, optional" error={fe[`${prefix}.additionalNo`]}><Input name={`${prefix}.additionalNo`} defaultValue={g("additionalNo")} inputMode="numeric" maxLength={4} /></Field>
      <Field label="District"><Input name={`${prefix}.district`} defaultValue={g("district")} /></Field>
      <Field label="City"><Input name={`${prefix}.city`} defaultValue={g("city")} /></Field>
      <Field label="Postal code" hint="5 digits"><Input name={`${prefix}.zipCode`} defaultValue={g("zipCode")} inputMode="numeric" maxLength={5} /></Field>
      <Field label="Unit / area" hint="Optional"><Input name={`${prefix}.line2`} defaultValue={g("line2")} /></Field>
      <div className="col-span-2"><Field label="Country" hint="Only for a customer abroad, e.g. AE or United Arab Emirates"><Input name={`${prefix}.country`} defaultValue={g("country")} /></Field></div>
      <input type="hidden" name={`${prefix}.state`} value={g("state")} />
      <input type="hidden" name={`${prefix}.stateCode`} value={g("stateCode")} />
      <p className="col-span-2 text-[12.5px] text-ink-soft">Needed for a B2B tax invoice — ZATCA rejects one without it.</p>
    </div>
  );
}
