"use client";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate } from "@/lib/format";
import { SANDBOX_VAT } from "@/lib/zatca/api";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { UnitSeller, ZatcaSettings, ZatcaShopAddress } from "@/lib/services/zatca";
import { saveShopZatcaAddressAction, saveZatcaSettingsAction, zatcaOnboardAction, zatcaRenewAction, zatcaResignTestBillsAction } from "./actions";

type Unit = { id: number; locationId: number | null; shop: string | null; env: string; status: string; commonName: string; serialNumber: string; orgUnit: string; icv: number; certExpiresAt: string | null; lastError: string | null; seller: UnitSeller | null };
type Shop = { id: number; name: string; code: string | null; address: ZatcaShopAddress };
type Overview = {
  units: Unit[];
  shops: Shop[];
  /** bills signed on a test device: all, and those whose shop now signs on Production (services/zatca.ts zatcaTestSigned) */
  testSigned?: { total: number; ready: number };
  /** docs/36 §9 — on the website: the units on the business's PCs, as each PC sent them up (set up and renewed on the PC) */
  pcUnits?: Array<{ id: number; shop: string | null; env: string; status: string; commonName: string; icv: number; certExpiresAt: string | null; pc: string; copiedAt: string | null }>;
};

const ENV_LABEL: Record<string, string> = { sandbox: "Developer sandbox (test)", simulation: "Simulation (Fatoora test portal)", production: "Production (live)" };
const DAY = 86_400_000;
const daysLeft = (iso: string | null) => (iso ? Math.floor((new Date(iso).getTime() - Date.now()) / DAY) : null);
const EMPTY: ZatcaShopAddress = { street: "", building: "", district: "", city: "", postalZone: "", additional: "" };
const oneLine = (a: ZatcaShopAddress) => [a.building && a.street ? `${a.building} ${a.street}` : a.street, a.district, a.city, a.postalZone].filter(Boolean).join(", ");

/** A national address ZATCA takes (BR-KSA-37 / 66 / 67) — the full check is on the server. */
const complete = (a: ZatcaShopAddress) => !!(a.street && /^\d{4}$/.test(a.building) && a.district && a.city && /^\d{5}$/.test(a.postalZone));
type SellerForm = { sellerName: string; vatNumber: string; crn: string; industry: string } & ZatcaShopAddress;

/** Defaults for a new unit: named after the shop, serial ending in its code. */
const egsFor = (shop: Shop | null) => {
  const tag = shop ? (shop.code || String(shop.id)).replace(/[|\s]+/g, "-") : "0001";
  return { commonName: shop ? `POS-${tag}` : "POS-1", serialNumber: `1-Quikpair|2-POS|3-${tag}`, orgUnit: shop ? shop.name : "Main branch" };
};

/**
 * Settings › ZATCA: the business's seller details, Phase 2 on/off, one EGS unit per shop (or one for the whole business),
 * each shop's national address, and what happened to the latest bills (reported / cleared / rejected, retry).
 */
/** `section`: "seller" = the seller card (and the Phase 2 switch); "devices" = set up a unit, the units, shop addresses. */
export function ZatcaSettingsForm({ settings, problemsFor, vatNumber, businessName = "", overview, section, currency = "SAR", aside }: { settings: ZatcaSettings; problemsFor: Record<string, string[]>; vatNumber: string; businessName?: string; overview: Overview; section: "seller" | "devices"; currency?: string; /** next to the seller card: when bills are sent */ aside?: ReactNode }) {
  const router = useRouter();
  const [f, setF] = useState(settings);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [where, setWhere] = useState("");
  const shopOf = (id: string) => overview.shops.find((x) => String(x.id) === id) ?? null;
  /**
   * The company and branch a new device signs as (kept on the device, like aipos's per-branch ZATCA details): what that
   * shop's current device was set up with, else the business's name and VAT number, the ZATCA CRN / industry and the
   * shop's national address (or the business's).
   */
  const sellerFor = (id: string): SellerForm => {
    const own = overview.units.find((u) => (id ? String(u.locationId) === id : u.locationId == null) && u.seller)?.seller;
    if (own) return { sellerName: own.name, vatNumber: own.vatNumber, crn: own.crn, industry: own.industry, ...EMPTY, ...own.address };
    const shop = id ? overview.shops.find((x) => String(x.id) === id)?.address : undefined;
    const biz: ZatcaShopAddress = { street: settings.street, building: settings.building, district: settings.district, city: settings.city, postalZone: settings.postalZone, additional: settings.additional };
    return { sellerName: businessName, vatNumber, crn: settings.crn, industry: settings.industry || "Retail", ...(shop && complete(shop) ? shop : biz) };
  };
  const [egs, setEgs] = useState({ env: "simulation" as "sandbox" | "simulation" | "production", otp: "", invoiceTypes: "1100" as "1100" | "1000" | "0100", ...egsFor(null), ...sellerFor("") });
  const sv = (k: keyof SellerForm) => (e: { target: { value: string } }) => setEgs({ ...egs, [k]: e.target.value });
  const [editing, setEditing] = useState<{ id: number; a: ZatcaShopAddress } | null>(null);
  const [renewing, setRenewing] = useState<Unit | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof ZatcaSettings) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const unitHere = overview.units.find((u) => (where ? String(u.locationId) === where : u.locationId == null));
  const expiring = overview.units.filter((u) => u.status === "active" && (daysLeft(u.certExpiresAt) ?? 99) <= 30);
  const tz = useTimeZone();
  const day = (iso: string | null) => fmtDate(iso, tz);

  const pick = (id: string) => { setWhere(id); setErrors({}); setEgs({ ...egs, otp: "", ...egsFor(shopOf(id)), ...sellerFor(id) }); };
  const save = () => start(async () => {
    const r = await saveZatcaSettingsAction(f);
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); toast("ZATCA settings saved"); router.refresh();
  });
  const onboard = () => start(async () => {
    const r = await zatcaOnboardAction({ ...egs, locationId: where ? Number(where) : null });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); setEgs({ ...egs, otp: "" }); toast(`Set up ${where ? `for ${shopOf(where)?.name}` : "for the whole business"} — new bills there are signed and sent to ZATCA`); router.refresh();
  });
  const saveShop = () => editing && start(async () => {
    const r = await saveShopZatcaAddressAction({ locationId: editing.id, ...editing.a });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); setEditing(null); toast("Shop address saved"); router.refresh();
  });
  const resignTest = () => start(async () => {
    const r = await zatcaResignTestBillsAction({});
    if (!r.ok) { toast(r.error.message, "error"); return; }
    const { signed, of, failed } = r.data;
    toast(`Signed ${signed} of ${of} on Production${failed.length ? ` — not signed: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? ` and ${failed.length - 3} more` : ""}` : ""}`, failed.length ? "error" : undefined);
    router.refresh();
  });
  const ed = (k: keyof ZatcaShopAddress) => (e: { target: { value: string } }) => editing && setEditing({ ...editing, a: { ...editing.a, [k]: e.target.value } });

  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      {section === "devices" && expiring.length > 0 && (
        <div className="lg:col-span-2"><Alert>
          {expiring.map((u) => { const d = daysLeft(u.certExpiresAt)!; return <div key={u.id}>The certificate of <b>{u.shop ?? "the whole business"}</b> ({u.commonName}) {d < 0 ? "has run out" : `runs out in ${d} day${d === 1 ? "" : "s"}`} ({day(u.certExpiresAt)}). Press <b>Renew certificate</b> on its row with an OTP from the Fatoora portal — the device keeps its counter and chain.</div>; })}
        </Alert></div>
      )}

      {section === "devices" && (overview.testSigned?.total ?? 0) > 0 && (() => { const ts = overview.testSigned!; return (
        <div id="test-bills" className="lg:col-span-2"><Alert tone={ts.ready ? undefined : "info"}>
          <div><b>{ts.total} bill{ts.total === 1 ? " was" : "s were"} signed on a test device</b> (developer sandbox or simulation). ZATCA&apos;s live system doesn&apos;t have {ts.total === 1 ? "it" : "them"}, so {ts.total === 1 ? "it isn't a valid tax invoice" : "they aren't valid tax invoices"} yet.</div>
          {ts.ready > 0
            ? <div className="mt-2 flex flex-wrap items-center gap-2"><span>{ts.ready} can be signed again now on {ts.ready === ts.total ? "their" : "its"} shop&apos;s Production device, oldest first, and sent to ZATCA. The test signature stays in each bill&apos;s history.</span><Button onClick={resignTest} disabled={pending}>Sign again on Production</Button></div>
            : <div className="mt-1">Set up a <b>Production</b> device below, then sign them again here.</div>}
          {ts.ready > 0 && ts.ready < ts.total && <div className="mt-1 text-[12px]">{ts.total - ts.ready} more {ts.total - ts.ready === 1 ? "is" : "are"} from shops that still sign on a test device.</div>}
        </Alert></div>
      ); })()}

      {section === "seller" && <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Seller details on the invoice</h2>
        <div className="text-[12px] text-ink-soft">VAT number: <b>{vatNumber || "—"}</b> (Settings › Business). The address must be the national address: 4-digit building number, 5-digit postal code. Shops without an address of their own (Devices &amp; setup › Shop addresses) use this one.</div>
        {(problemsFor[""] ?? []).length > 0 && <Alert tone="info">Still needed: {problemsFor[""]!.join(", ")}.</Alert>}
        <Field label="Commercial registration (CRN)" error={errors.crn}><Input value={f.crn} onChange={set("crn")} inputMode="numeric" maxLength={10} /></Field>
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2"><Field label="Street" error={errors.street}><Input value={f.street} onChange={set("street")} /></Field></div>
          <Field label="Building no." error={errors.building}><Input value={f.building} onChange={set("building")} inputMode="numeric" maxLength={4} /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="District" error={errors.district}><Input value={f.district} onChange={set("district")} /></Field>
          <Field label="City" error={errors.city}><Input value={f.city} onChange={set("city")} /></Field>
          <Field label="Postal code" error={errors.postalZone}><Input value={f.postalZone} onChange={set("postalZone")} inputMode="numeric" maxLength={5} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Additional number (optional)"><Input value={f.additional} onChange={set("additional")} /></Field>
          <Field label="Industry"><Input value={f.industry} onChange={set("industry")} /></Field>
        </div>
        {/* docs/36 C6: ZATCA wants the VAT total in SAR as well — only asked when the business doesn't bill in SAR */}
        {currency !== "SAR" && <Field label={`Rate to SAR (1 ${currency} = ? SAR)`} error={errors.sarRate}><Input value={f.sarRate} onChange={set("sarRate")} inputMode="decimal" placeholder="3.75" /></Field>}
        <Checkbox label="Phase 2 — sign every bill and send it to ZATCA (needs a unit set up under Devices & setup)" checked={f.phase2} onChange={(e) => setF({ ...f, phase2: e.target.checked })} />
        <div><Button onClick={save} disabled={pending}>Save</Button></div>
      </Card>}
      {section === "seller" && aside}

      {section === "devices" && <>
      <Card className="flex flex-col gap-3 lg:col-span-2">
        <h2 className="font-bold">Set up a unit (EGS) with ZATCA</h2>
        <div className="text-[12px] text-ink-soft">Each shop can have its own unit, with its own certificate, invoice counter and address. A shop without one signs on the unit for the whole business. In the Fatoora portal (fatoora.zatca.gov.sa) choose <i>Onboard new solution unit / device</i> to get a 6-digit OTP for each one. Test with <b>Simulation</b> first.</div>
        <Field label="For"><Select value={where} onChange={(e) => pick(e.target.value)}>
          <option value="">The whole business (shops without their own)</option>
          {overview.shops.map((l) => <option key={l.id} value={l.id}>{l.name}{overview.units.some((u) => u.locationId === l.id) ? " · has its own unit" : ""}</option>)}
        </Select></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Environment"><Select value={egs.env} onChange={(e) => setEgs({ ...egs, env: e.target.value as typeof egs.env })}>{Object.entries(ENV_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="OTP" error={errors.otp} hint={egs.env === "sandbox" ? "Sandbox: 123345 — developers only: works only with ZATCA's sample VAT number, so its bills are never real tax invoices" : egs.env === "simulation" ? "From the Fatoora Simulation portal, valid 1 hour" : "From the live Fatoora portal, valid 1 hour"}><Input value={egs.otp} onChange={(e) => setEgs({ ...egs, otp: e.target.value })} inputMode="numeric" maxLength={6} /></Field>
          <Field label="Device name" error={errors.commonName}><Input value={egs.commonName} onChange={(e) => setEgs({ ...egs, commonName: e.target.value })} /></Field>
          <Field label="Branch name" error={errors.orgUnit}><Input value={egs.orgUnit} onChange={(e) => setEgs({ ...egs, orgUnit: e.target.value })} /></Field>
          <Field label="Serial" error={errors.serialNumber} hint="1-solution|2-model|3-serial"><Input value={egs.serialNumber} onChange={(e) => setEgs({ ...egs, serialNumber: e.target.value })} /></Field>
          <Field label="Issues"><Select value={egs.invoiceTypes} onChange={(e) => setEgs({ ...egs, invoiceTypes: e.target.value as typeof egs.invoiceTypes })}><option value="1100">B2B and B2C (standard + simplified)</option><option value="0100">B2C only (simplified)</option><option value="1000">B2B only (standard)</option></Select></Field>
        </div>
        <div className="mt-1 border-t border-line-soft pt-3">
          <div className="font-medium">Company and branch on this device</div>
          <div className="text-[12px] text-ink-soft">What ZATCA registers this device under and what every bill it signs shows as the seller. Filled in from {unitHere?.seller ? "this shop's current device" : "Settings › Business and the shop's address"} — change anything that is different for this branch. The legal name and VAT number go into the device&apos;s certificate: changing them later means setting the device up again.</div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2"><Field label="Legal name (as registered for VAT)" error={errors.sellerName}><Input value={egs.sellerName} onChange={sv("sellerName")} maxLength={127} /></Field></div>
          <Field label="VAT number" error={errors.vatNumber} hint={egs.env === "sandbox" ? `Sandbox only accepts ZATCA's sample ${SANDBOX_VAT} — for your own, choose Simulation` : undefined}><Input value={egs.vatNumber} onChange={sv("vatNumber")} inputMode="numeric" maxLength={15} /></Field>
          <Field label="Commercial registration (CRN)" error={errors.crn} hint="This branch's CR number, 10 digits"><Input value={egs.crn} onChange={sv("crn")} inputMode="numeric" maxLength={10} /></Field>
          <Field label="Industry" error={errors.industry}><Input value={egs.industry} onChange={sv("industry")} placeholder="Retail" /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2"><Field label="Street" error={errors.street}><Input value={egs.street} onChange={sv("street")} /></Field></div>
          <Field label="Building no." error={errors.building}><Input value={egs.building} onChange={sv("building")} inputMode="numeric" maxLength={4} /></Field>
          <Field label="District" error={errors.district}><Input value={egs.district} onChange={sv("district")} /></Field>
          <Field label="City" error={errors.city}><Input value={egs.city} onChange={sv("city")} /></Field>
          <Field label="Postal code" error={errors.postalZone}><Input value={egs.postalZone} onChange={sv("postalZone")} inputMode="numeric" maxLength={5} /></Field>
          <Field label="Additional number (optional)" error={errors.additional}><Input value={egs.additional} onChange={sv("additional")} inputMode="numeric" maxLength={4} /></Field>
        </div>
        <div><Button onClick={onboard} disabled={pending}>{unitHere ? "Set up again" : "Set up with ZATCA"}</Button></div>
        <div className="text-[11.5px] text-ink-soft">This makes a key on this server, asks ZATCA for a compliance certificate, sends ZATCA its test invoices, then gets the production certificate. Setting up again starts a new unit with a new chain for this shop only; other shops keep signing.</div>
      </Card>

      <Card className="flex flex-col gap-2 lg:col-span-2">
        <h2 className="font-bold">Units</h2>
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-left text-ink-soft"><th>Signs for</th><th>Device</th><th>Company</th><th>Environment</th><th>Status</th><th>Bills signed</th><th>Certificate until</th><th>Last problem</th><th /></tr></thead>
          <tbody>
            {overview.units.map((u) => { const d = daysLeft(u.certExpiresAt); return (
              <tr key={u.id} className="border-t border-line-soft align-top">
                <td className="font-medium">{u.shop ?? "Whole business"}</td>
                <td>{u.commonName} <span className="text-ink-soft">· {u.serialNumber}</span></td>
                <td className="text-[12px]">{u.seller ? <>{u.seller.name}<div className="text-ink-soft">VAT {u.seller.vatNumber}{u.seller.crn ? ` · CR ${u.seller.crn}` : ""}</div></> : <span className="text-ink-soft">Business details</span>}</td>
                <td>{ENV_LABEL[u.env] ?? u.env}</td>
                <td><Badge tone={u.status === "active" ? "blue" : "red"}>{u.status}</Badge></td>
                <td>{u.icv}</td>
                <td>{day(u.certExpiresAt)}{d != null && d <= 30 && <> <Badge tone="red">{d < 0 ? "ran out" : `${d} days left`}</Badge></>}</td>
                <td className="max-w-[360px] text-[11.5px]">{u.lastError || "—"}</td>
                <td className="whitespace-nowrap text-right">{u.status === "active" && <Button variant={d != null && d <= 30 ? "primary" : "secondary"} className="!h-7 !px-2 !text-[12px]" onClick={() => setRenewing(u)}>Renew certificate</Button>}</td>
              </tr>
            ); })}
            {!overview.units.length && <tr><td colSpan={9} className="py-3 text-ink-soft">No unit yet. Set one up above, for the whole business or for each shop.</td></tr>}
          </tbody>
        </table>
        <div className="text-[11.5px] text-ink-soft">Renew keeps the device, its counter and its chain. &ldquo;Set up again&rdquo; is for a new or broken device — it starts a new chain from counter 1.</div>
        {renewing && <RenewModal unit={renewing} day={day} onClose={() => setRenewing(null)} onDone={() => { setRenewing(null); router.refresh(); }} />}
      </Card>

      {!!overview.pcUnits?.length && <Card className="flex flex-col gap-2 lg:col-span-2">
        <h2 className="font-bold">Units on your PCs</h2>
        <div className="text-[12px] text-ink-soft">Each PC signs its own bills with its own unit, also offline. Its bills, ZATCA&apos;s answers and its certificate are copied here when it syncs. Set up or renew these on the PC itself.</div>
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-left text-ink-soft"><th>PC</th><th>Signs for</th><th>Device</th><th>Environment</th><th>Status</th><th>Bills signed</th><th>Certificate until</th><th>Last copied</th></tr></thead>
          <tbody>
            {overview.pcUnits.map((u) => { const d = daysLeft(u.certExpiresAt); return (
              <tr key={u.id} className="border-t border-line-soft align-top">
                <td className="font-semibold text-brand">{u.pc}</td>
                <td>{u.shop ?? "Whole business"}</td>
                <td>{u.commonName}</td>
                <td>{ENV_LABEL[u.env] ?? u.env}</td>
                <td><Badge tone={u.status === "active" ? "blue" : "red"}>{u.status}</Badge></td>
                <td>{u.icv}</td>
                <td>{day(u.certExpiresAt)}{d != null && d <= 30 && <> <Badge tone="red">{d < 0 ? "ran out" : `${d} days left`}</Badge></>}</td>
                <td>{day(u.copiedAt)}</td>
              </tr>
            ); })}
          </tbody>
        </table>
      </Card>}

      <Card className="flex flex-col gap-2 lg:col-span-2">
        <h2 className="font-bold">Shop addresses</h2>
        <div className="text-[12px] text-ink-soft">Each shop&apos;s national address, used to fill in a new device for that shop (a device keeps the address it was set up with), and on the bills of devices set up before devices had their own details. Leave a shop empty to use the business address.</div>
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-left text-ink-soft"><th>Shop</th><th>National address</th><th /></tr></thead>
          <tbody>
            {overview.shops.map((l) => { const own = oneLine(l.address); return (
              <tr key={l.id} className="border-t border-line-soft align-top">
                <td className="font-medium">{l.name}</td>
                <td>{own || <span className="text-ink-soft">Business address</span>}</td>
                <td className="text-right"><Button variant="secondary" onClick={() => { setErrors({}); setEditing({ id: l.id, a: { ...EMPTY, ...l.address } }); }} disabled={pending}>Edit</Button></td>
              </tr>
            ); })}
          </tbody>
        </table>
        {editing && (
          <div className="mt-1 flex flex-col gap-3 rounded-lg border border-line-soft p-3">
            <div className="font-medium">{overview.shops.find((l) => l.id === editing.id)?.name}</div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2"><Field label="Street" error={errors.street}><Input value={editing.a.street} onChange={ed("street")} /></Field></div>
              <Field label="Building no." error={errors.building}><Input value={editing.a.building} onChange={ed("building")} inputMode="numeric" maxLength={4} /></Field>
              <Field label="District" error={errors.district}><Input value={editing.a.district} onChange={ed("district")} /></Field>
              <Field label="City" error={errors.city}><Input value={editing.a.city} onChange={ed("city")} /></Field>
              <Field label="Postal code" error={errors.postalZone}><Input value={editing.a.postalZone} onChange={ed("postalZone")} inputMode="numeric" maxLength={5} /></Field>
              <Field label="Additional number (optional)"><Input value={editing.a.additional} onChange={ed("additional")} /></Field>
            </div>
            <div className="flex gap-2">
              <Button onClick={saveShop} disabled={pending}>Save</Button>
              <Button variant="secondary" onClick={() => setEditing({ ...editing, a: { ...EMPTY } })} disabled={pending}>Clear (use the business address)</Button>
              <Button variant="secondary" onClick={() => setEditing(null)} disabled={pending}>Cancel</Button>
            </div>
          </div>
        )}
      </Card>
      </>}
    </div>
  );
}

/** docs/36 L1, mock-up docs/mockups/zatca-phase-c.html §1: renew a device's certificate with an OTP. */
function RenewModal({ unit, day, onClose, onDone }: { unit: Unit; day: (iso: string | null) => string; onClose: () => void; onDone: () => void }) {
  const [otp, setOtp] = useState(unit.env === "sandbox" ? "123345" : "");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const renew = () => start(async () => {
    setErr(null);
    const r = await zatcaRenewAction({ unitId: unit.id, otp });
    if (!r.ok) { setErr(r.error.fieldErrors?.otp?.[0] ?? r.error.message); return; }
    toast(`${r.data.device} renewed — valid to ${r.data.certExpiresAt ? day(new Date(r.data.certExpiresAt).toISOString()) : "—"}. Bills from now carry the new certificate.`);
    onDone();
  });
  return (
    <Modal title={`Renew certificate — ${unit.commonName}`} onClose={onClose} width="w-[460px]">
      <div className="mb-2 text-[12px] text-ink-soft">Valid to {day(unit.certExpiresAt)} · counter #{unit.icv} · {ENV_LABEL[unit.env] ?? unit.env}</div>
      <ol className="mb-3 ml-4 list-decimal text-[12.5px]">
        <li>Open the Fatoora portal › <b>Renew existing cryptographic stamp identifier (CSID)</b>.</li>
        <li>Ask for <b>one</b> OTP — it works for 1 hour.</li>
        <li>Type it here.</li>
      </ol>
      <Field label="OTP from the Fatoora portal" error={err ? [err] : undefined}>
        <Input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" className="w-40 tracking-[4px]" autoFocus />
      </Field>
      <div className="my-3 rounded-md border border-blue-200 bg-blue-50 p-2 text-[12px] text-brand-2">
        Kept: the device, its counter (#{unit.icv}) and its chain — the next bill is #{unit.icv + 1} and points at the last one. A new key is made on this server and ZATCA issues a new certificate for it.
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={renew} disabled={pending || otp.length !== 6}>{pending ? "Renewing…" : "Renew"}</Button>
      </div>
    </Modal>
  );
}
