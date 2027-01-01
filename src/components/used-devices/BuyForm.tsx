"use client";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import type { PaymentAccountOption } from "@/lib/payments/account-fit";
import { MultiPayField, splitProblem, type MultiPayMethod, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { isValidImei, normaliseSerial } from "@/lib/serials";
import { conditionScore, ID_TYPES, questionsFor, suggestGrade, typePrices, type DeviceType, type UsedDeviceSettings } from "@/lib/services/used-devices-config";
import type { ImeiCheck, ModelMemory, PriceHint } from "@/lib/services/used-devices";
import { buyDevice, checkImei, findSeller, modelMemoryAction, priceHintAction, sellerIdProofsAction, setListed as listPhone, copyStoredIdProof } from "@/app/(app)/used-devices/actions";
import type { StoredIdProof } from "@/lib/services/used-devices-money";
import { CameraScan } from "@/components/shared/CameraScan";
import { uploadAttachmentAction } from "@/lib/attachment-actions";
import { ConditionChecklist, IncludedChips, type Answers } from "./ConditionChecklist";
import { PhotoPicker } from "./PhotoPicker";
import { shrinkImage } from "./shrink";
import { PhoneInput } from "@/components/phone/PhoneInput";
import { displayTimeZone } from "@/lib/format";
import { localDay } from "@/lib/dates";
import { useTimeZone } from "@/components/phone/CountryContext";

type Opt = { id: number; name: string };
type Errors = Record<string, string[]>;

const PHONE_BRANDS = ["Apple", "Samsung", "OnePlus", "Xiaomi", "Redmi", "Vivo", "Oppo", "Realme", "Motorola", "Google", "Nothing", "iQOO", "Poco"];
const PC_BRANDS = ["Dell", "HP", "Lenovo", "Asus", "Acer", "Apple", "MSI", "Microsoft"];
const BRAND_HINTS: Record<string, string[]> = {
  phone: PHONE_BRANDS, tablet: ["Apple", "Samsung", "Lenovo", "Xiaomi", "OnePlus", "Realme"], laptop: PC_BRANDS, desktop: PC_BRANDS,
  watch: ["Apple", "Samsung", "Garmin", "Amazfit", "Noise", "boAt", "Fitbit"], camera: ["Canon", "Nikon", "Sony", "Fujifilm", "GoPro", "Panasonic"],
  console: ["Sony", "Microsoft", "Nintendo", "Valve"], tv: ["Samsung", "LG", "Sony", "Mi", "TCL", "OnePlus"], audio: ["Sony", "JBL", "Bose", "Apple", "boAt", "Sennheiser"],
};
type ModelOpt = { type: string; brand: string; model: string };

/** Buy a device of any type (modules/used-devices.md §1, docs/30 §1). Ctrl+S saves; Esc goes back. One save, one transaction on the server. */
export function BuyForm({ settings, locations, defaultLocationId, sym, methods: allMethods, accounts: allAccounts, brands, models = [], canSeeSeller, initialMobile = "", back = null }: {
  settings: UsedDeviceSettings; locations: Opt[]; defaultLocationId: number | null; sym: string; methods: MultiPayMethod[]; accounts: PaymentAccountOption[]; brands: string[]; models?: ModelOpt[]; canSeeSeller: boolean;
  /** trade-in from the POS (docs/30 §5): the seller is the bill's customer, and Save goes back to the counter */ initialMobile?: string; back?: "pos" | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const [locationId, setLocationId] = useState<number | null>(defaultLocationId);
  // a branch with its own payment accounts shows only its ways of paying
  const { methods, accounts } = payChoices(allMethods, allAccounts, locationId);
  const shown = settings.deviceTypes.filter((t) => !t.hidden);
  const [typeKey, setTypeKey] = useState(shown[0]?.key ?? "phone");
  const dt: DeviceType = settings.deviceTypes.find((t) => t.key === typeKey) ?? shown[0]!;
  const notAPhone = dt.idKind !== "imei";
  const questions = questionsFor(settings, dt);
  const [specs, setSpecs] = useState<Record<string, string>>({});
  const has = (k: string) => dt.specs.some((f) => f.key === k);
  const [wiped, setWiped] = useState(false); const [stolenChecked, setStolenChecked] = useState(false);
  const [memoryRes, setMemory] = useState<ModelMemory | null>(null);
  const [imei, setImei] = useState(""); const [imei2, setImei2] = useState("");
  const [lastCheck, setCheck] = useState<ImeiCheck | null>(null);
  const [brand, setBrand] = useState(""); const [model, setModel] = useState(""); const [storage, setStorage] = useState(""); const [ram, setRam] = useState(""); const [colour, setColour] = useState("");
  const [battery, setBattery] = useState(""); const [included, setIncluded] = useState<string[]>([]);
  const [answers, setAnswers] = useState<Answers>({}); const [grade, setGrade] = useState<string | null>(null); const [remarks, setRemarks] = useState("");
  const [mobile, setMobile] = useState(initialMobile); const [name, setName] = useState(""); const [address, setAddress] = useState(""); const [sellerId, setSellerId] = useState<number | null>(null);
  const [idType, setIdType] = useState<string>(ID_TYPES[0]); const [idNumber, setIdNumber] = useState(""); const [declaration, setDeclaration] = useState(false);
  const [price, setPrice] = useState(""); const [asking, setAsking] = useState(""); const [minPrice, setMinPrice] = useState(""); const [pricesTouched, setPricesTouched] = useState(false);
  const [listed, setListed] = useState(true); const [marginScheme, setMarginScheme] = useState(settings.marginSchemeDefault);
  const [photos, setPhotos] = useState<File[]>([]); const [idPhotos, setIdPhotos] = useState<File[]>([]);
  const [hintRes, setHint] = useState<PriceHint | null>(null);
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [payRef, setPayRef] = useState(""); const [payNote, setPayNote] = useState("");
  const [idVerified, setIdVerified] = useState(false);
  // ID-proof images we already hold for a picked seller: reuse the newest, or take a new photo ("Update ID proof")
  const [stored, setStored] = useState<StoredIdProof[]>([]); const [updateId, setUpdateId] = useState(false);
  const reuseId = !!sellerId && stored.length > 0 && !updateId && !idPhotos.length;
  const [payNow, setPayNow] = useState(true); const [methodId, setMethodId] = useState<number | null>(methods[0]?.id ?? null); const [accountId, setAccountId] = useState<number | null>(null); const [payAmount, setPayAmount] = useState("");

  // IMEI live check (debounced): Luhn on the client at once, duplicates from the server
  const n = normaliseSerial(imei);
  const luhnBad = !notAPhone && n.length >= 15 && !isValidImei(n);
  const check = lastCheck && lastCheck.number === n && n.length >= (notAPhone ? 4 : 15) ? lastCheck : null; // the answer for what is typed now
  const seq = useRef(0);
  useEffect(() => {
    const my = ++seq.current;
    if (n.length < (notAPhone ? 4 : 15)) return;
    const t = setTimeout(async () => { const r = await checkImei({ imei: n, notAPhone }); if (my === seq.current && r.ok) setCheck(r.data); }, 250);
    return () => clearTimeout(t);
  }, [n, notAPhone]);

  // model memory: the last one of this brand + model fills the empty spec boxes; recent buys / sales by grade
  const memSeq = useRef(0);
  const filledFor = useRef("");
  useEffect(() => {
    const my = ++memSeq.current;
    if (!brand.trim() || !model.trim()) return;
    const t = setTimeout(async () => {
      const r = await modelMemoryAction({ brand, model });
      if (my !== memSeq.current) return;
      const m = r.ok ? r.data : null;
      setMemory(m);
      const id = `${brand.trim().toLowerCase()}|${model.trim().toLowerCase()}`;
      if (m?.last && filledFor.current !== id) {
        filledFor.current = id;
        const l = m.last;
        if (l.deviceType === typeKey) {
          setStorage((v) => v || l.storage || ""); setRam((v) => v || l.ram || ""); setColour((v) => v || l.colour || "");
          setSpecs((v) => { const o = { ...v }; for (const [k, x] of Object.entries(l.specs)) if (!o[k]) o[k] = String(x); return o; });
        }
      }
    }, 450);
    return () => clearTimeout(t);
  }, [brand, model, typeKey]);
  const memory = brand.trim() && model.trim() ? memoryRes : null;
  const pickType = (k: string) => {
    if (k === typeKey) return;
    setTypeKey(k); setAnswers({}); setGrade(null); setIncluded([]); setSpecs({}); setImei2(""); setCheck(null); filledFor.current = "";
  };

  // price suggestion: how devices of this brand + model (+ storage) sold before
  const hintSeq = useRef(0);
  useEffect(() => {
    const my = ++hintSeq.current;
    if (!brand.trim() || !model.trim()) return;
    const t = setTimeout(async () => { const r = await priceHintAction({ brand, model, storage: storage || null }); if (my === hintSeq.current) setHint(r.ok ? r.data : null); }, 400);
    return () => clearTimeout(t);
  }, [brand, model, storage]);
  // no brand + model: no suggestion (derived, not reset from the effect)
  const hint = brand.trim() && model.trim() ? hintRes : null;

  const suggestedGrade = suggestGrade(settings.grades, conditionScore(questions, answers));
  // default asking / minimum price follow the price paid until the user changes them
  const defaults = typePrices(Number(price) || 0, settings, dt);
  const askingShown = pricesTouched ? asking : Number(price) > 0 ? defaults.asking : "";
  const minShown = pricesTouched ? minPrice : Number(price) > 0 ? defaults.min : "";

  const lookupSeller = async (typed = mobile) => {
    const m = typed.trim();
    if (m.replace(/\D/g, "").length < 6) return;
    const r = await findSeller({ mobile: m });
    if (r.ok && r.data) {
      setSellerId(r.data.id); setName(r.data.name); setIdVerified(r.data.idVerified); setUpdateId(false);
      void sellerIdProofsAction({ contactId: r.data.id }).then((p) => setStored(p.ok ? p.data : []));
      if (r.data.address && !address) setAddress(r.data.address);
      if (r.data.idProofNumber && !idNumber) { setIdNumber(r.data.idProofNumber); if (r.data.idProofType) setIdType(r.data.idProofType); }
    } else { setSellerId(null); setStored([]); }
  };
  // trade-in: look the customer up once
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!initialMobile) return;
    const t = setTimeout(() => void lookupSeller(initialMobile), 0);
    return () => clearTimeout(t);
  }, []);


  const tz = useTimeZone(); const today = localDay(new Date(), tz); const [docDate, setDocDate] = useState(today);
  const err = (k: string) => errors[k];
  const payTotal = payAmount === "" ? Number(price) || 0 : Number(payAmount) || 0;
  const save = () => start(async () => {
    setErrors({}); setFormError(null);
    const wrong = payNow ? splitProblem(split, payTotal, sym) : null;
    if (wrong) { setFormError(wrong); return; }
    if (dt.requireWipe && !wiped) { setErrors({ wiped: ["Tick it once the data is wiped"] }); setFormError("Wipe the data and remove the seller's accounts first, then tick it"); return; }
    if (settings.idRequired && !idPhotos.length && !reuseId) { setErrors({ idPhoto: ["Take a photo of the seller's ID proof"] }); setFormError("Take a photo of the seller's ID proof (Settings › Used devices requires it)"); return; }
    const r = await buyDevice({
      locationId, docDate, imei: n, imei2: (dt.extraIdLabel && imei2) || null, notAPhone, deviceType: dt.key, specs, wiped, stolenChecked: dt.stolenCheck && stolenChecked,
      brand, model, storage: has("storage") ? storage : null, ram: has("ram") ? ram : null, colour: has("colour") ? colour : null, batteryHealth: has("battery") ? battery : null,
      included, condition: answers, grade, remarks,
      seller: { contactId: sellerId, name, mobile, address: address || null }, idProofType: idType, idProofNumber: idNumber, declaration, idVerified,
      price, askingPrice: askingShown, minPrice: minShown, listed, marginScheme,
      pay: payNow ? { amount: payTotal, split, paymentMethodId: methodId, accountId, referenceNo: payRef || null, note: payNote || null } : null,
    });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setFormError(r.error.message); toast(r.error.message, "error"); return; }
    toast(`Bought · ${r.data.docNo ?? ""}`);
    if (r.data.warning) toast(r.data.warning, "error");
    // the phone exists now: attach the photos, then list it if that waited for the ID proof
    const serialId = r.data.serialId;
    let idSaved = 0, failed = 0;
    for (const [kind, files] of [["id_proof", idPhotos], ["photo", photos]] as const) {
      for (const file of files) {
        const u = await uploadAttachmentAction({ entity: "used_device", entityId: serialId, kind, file: await shrinkImage(file) });
        if (u.ok) { if (kind === "id_proof") idSaved++; } else failed++;
      }
    }
    if (reuseId) { const c = await copyStoredIdProof({ serialId }); if (c.ok && c.data.copied) idSaved += c.data.copied; else toast("The stored ID proof could not be copied — add it on the device's page", "error"); }
    if (failed) toast(`${failed} photo${failed === 1 ? "" : "s"} could not be saved — add them on the device's page`, "error");
    if (r.data.listPending && idSaved) {
      const l = await listPhone({ serialId, listed: true });
      if (!l.ok) toast(l.error.message, "error");
    }
    router.push(back === "pos" ? "/pos" : `/used-devices/${serialId}?new=1`);
  });

  const blocked = !!check?.blocked || luhnBad;
  return (
    <form className="contents" onSubmit={(e) => { e.preventDefault(); if (!pending) save(); }}>
      <EditorLayout
        backHref="/used-devices" title={dt.key === "phone" ? "Buy a phone" : `Buy a ${dt.label.toLowerCase()}`} subtitle={dt.idKind === "imei" ? "Scan the IMEI (*#06#), check the device, pay the seller" : `Scan the ${dt.idLabel.toLowerCase()}, check the device, pay the seller`}
        hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
        footer={<div className="flex items-center gap-2">
          <div className="flex-1 text-[13px] text-ink-soft">{Number(price) > 0 ? <>Paying <b className="text-ink">{fmt(payNow ? (payAmount === "" ? price : payAmount) : 0, sym)}</b> of {fmt(price, sym)}</> : "Enter the price paid"}</div>
          <Button type="submit" disabled={pending || blocked} hotkey="Ctrl+S" data-hotkey="save">{pending ? "Saving…" : "Save buy"}</Button>
        </div>}
        side={<>
          <SideSection title="Seller">
            <Field label="Mobile" required error={err("seller.mobile")}>
              <PhoneInput defaultValue={mobile} onPhoneChange={(m) => { setMobile(m); setSellerId(null); setStored([]); }} onPhoneBlur={(m) => void lookupSeller(m)} required />
            </Field>
            {sellerId && <p className="text-[12.5px] text-accent-2">Existing contact — {name}</p>}
            <Field label="Name" required error={err("seller.name")}><Input value={name} onChange={(e) => setName(e.target.value)} disabled={!!sellerId} /></Field>
            <Field label="Address"><Textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="ID proof" required={settings.idRequired}><Select value={idType} onChange={(e) => setIdType(e.target.value)}>{ID_TYPES.map((t) => <option key={t}>{t}</option>)}</Select></Field>
              <Field label="ID number" required={settings.idRequired} error={err("idProofNumber")}><Input value={idNumber} onChange={(e) => setIdNumber(e.target.value)} autoComplete="off" /></Field>
            </div>
            {sellerId && stored.length > 0 && (
              <div className="rounded-lg border border-line-soft bg-zebra p-2 text-[12.5px]">
                <div className="flex items-center gap-2"><span className="font-semibold text-ink">ID proof on file ({stored.length})</span>
                  <button type="button" className="ml-auto text-brand hover:underline" onClick={() => setUpdateId((u) => !u)}>{updateId ? "Use the one on file" : "Update ID proof"}</button></div>
                {stored.some((x) => x.url) && <div className="mt-1 flex flex-wrap gap-1.5">{stored.filter((x) => x.url).map((x) => (
                  // eslint-disable-next-line @next/next/no-img-element -- a signed storage link
                  <a key={x.id} href={x.url!} target="_blank" rel="noreferrer"><img src={x.url!} alt={x.fileName} className="h-14 w-14 rounded border border-line object-cover" /></a>))}</div>}
                {!updateId && <p className="mt-1 text-ink-soft">The newest one is saved with this device. Take a new photo if the seller shows a different ID.</p>}
              </div>
            )}
            {(!sellerId || !stored.length || updateId) && <PhotoPicker label={updateId ? "New photo of the ID proof" : "Photo of the ID proof"} required={settings.idRequired && !reuseId} files={idPhotos} onChange={setIdPhotos} error={err("idPhoto")} />}
            <Checkbox label="I checked the ID proof (ID verified)" checked={idVerified} onChange={(e) => setIdVerified(e.target.checked)} />
            {!canSeeSeller && <p className="text-[12px] text-ink-soft">Seller details are saved for the KYC register; only managers see them later.</p>}
            <label className="flex items-start gap-2 rounded-lg border border-line-soft bg-zebra p-2 text-[13px]">
              <input type="checkbox" checked={declaration} onChange={(e) => setDeclaration(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
              <span>{settings.declarationText}{err("declaration") && <span className="block text-stop">{err("declaration")!.join(", ")}</span>}</span>
            </label>
          </SideSection>
          <SideSection title="Price">
            <Field label="Price paid to the seller" required error={err("price")}><Input type="number" step="any" min={0} value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Asking price" hint={`+${settings.marginPercent}%`} error={err("askingPrice")}><Input type="number" step="any" min={0} value={askingShown} onChange={(e) => { if (!pricesTouched) { setMinPrice(minShown); setPricesTouched(true); } setAsking(e.target.value); }} /></Field>
              <Field label="Minimum price" error={err("minPrice")}><Input type="number" step="any" min={0} value={minShown} onChange={(e) => { if (!pricesTouched) { setAsking(askingShown); setPricesTouched(true); } setMinPrice(e.target.value); }} /></Field>
            </div>
            {hint && (
              <div className="rounded-lg border border-line-soft bg-zebra p-2 text-[12.5px]">
                <div className="font-semibold text-ink">Like this {dt.key === "phone" ? "phone" : dt.label.toLowerCase()}</div>
                {hint.sold > 0
                  ? <div>Sold {hint.sold}: avg {fmt(hint.avgSell ?? 0, sym)}{hint.minSell !== hint.maxSell ? ` (${fmt(hint.minSell ?? 0, sym)} – ${fmt(hint.maxSell ?? 0, sym)})` : ""}{hint.avgDays != null ? ` · ~${hint.avgDays} days to sell` : ""}</div>
                  : <div>None sold yet</div>}
                {hint.avgBuy && <div className="text-ink-soft">Avg paid {fmt(hint.avgBuy, sym)}{hint.avgProfit ? ` · avg profit ${fmt(hint.avgProfit, sym)}` : ""}</div>}
                {hint.inStock > 0 && <div className="text-ink-soft">{hint.inStock} in stock now</div>}
              </div>
            )}
            {memory && memory.recent.length > 0 && (
              <div className="rounded-lg border border-line-soft p-2 text-[12.5px]">
                <div className="font-semibold text-ink">{brand} {model} at this shop</div>
                {memory.recent.map((e, k) => (
                  <div key={k} className="flex justify-between border-b border-line-soft py-0.5 last:border-0">
                    <span className="text-ink-soft">{e.kind === "sold" ? "Sold" : "Bought"} {new Date(e.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() })}{e.grade ? ` · grade ${e.grade}` : ""}{e.days != null ? ` · ${e.days} days` : ""}</span>
                    <b>{e.price != null ? fmt(e.price, sym) : "—"}</b>
                  </div>
                ))}
                {(() => { const g = memory.grades.find((x) => x.grade === (grade ?? suggestedGrade)); return g ? <div className="mt-1 text-accent-2">Grade {g.grade} ones sold for {fmt(g.avgSell, sym)} on average{g.avgDays != null ? `, in ${g.avgDays} days` : ""}.</div> : null; })()}
              </div>
            )}
            <Checkbox label="List for sale now (POS can sell it)" checked={listed} onChange={(e) => setListed(e.target.checked)} />
            {listed && settings.idRequired && <p className="text-[12px] text-ink-soft">Listed once the ID-proof photo is saved.</p>}
            <Checkbox label="Margin scheme (seller not GST-registered)" checked={marginScheme} onChange={(e) => setMarginScheme(e.target.checked)} />
          </SideSection>
          <SideSection title="Pay the seller">
            <div className="grid grid-cols-2 gap-2">
              <Choice on={payNow} onClick={() => setPayNow(true)}>Pay now</Choice>
              <Choice on={!payNow} onClick={() => setPayNow(false)}>Pay later</Choice>
            </div>
            {payNow ? <>
              {!split && <div className="flex flex-wrap gap-1.5">{methods.map((m) => <Choice key={m.id} on={methodId === m.id} onClick={() => setMethodId(m.id)} className="px-3">{m.name}</Choice>)}</div>}
              {payTotal > 0 && <MultiPayField split={split} onSplit={(l) => setSplit(l)} total={payTotal.toFixed(2)} sym={sym} methods={methods} accounts={accounts} paying />}
              {err("pay.paymentMethodId") && <p className="text-[12.5px] text-stop">{err("pay.paymentMethodId")!.join(", ")}</p>}
              <div className="grid grid-cols-2 gap-2">
                <Field label="Amount" hint="Blank = all of it"><Input type="number" step="any" min={0} value={payAmount} placeholder={price || "0"} onChange={(e) => setPayAmount(e.target.value)} /></Field>
                {!split && <Field label="Account"><Select value={accountId ?? ""} onChange={(e) => setAccountId(e.target.value ? Number(e.target.value) : null)}><option value="">Default</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
                {!split && <Field label="Reference"><Input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="UPI ref / cheque no." autoComplete="off" /></Field>}
                <Field label="Note"><Input value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="Advance, balance on Monday…" /></Field>
              </div>
            </> : <p className="text-[12.5px] text-ink-soft">The amount stays due to the seller (Purchases › supplier dues).</p>}
          </SideSection>
        </>}
      >
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          {formError && <Alert>{formError}</Alert>}
          <section className="gbox flex flex-col gap-2">
            <h2 className="font-semibold">What is it?</h2>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {shown.map((t) => (
                <button key={t.key} type="button" aria-pressed={t.key === dt.key} onClick={() => pickType(t.key)}
                  className={`flex h-14 flex-col items-center justify-center gap-0.5 rounded-lg border text-[13px] ${t.key === dt.key ? "border-accent bg-brand-soft font-semibold text-accent-2 shadow-[inset_0_0_0_1px_var(--color-accent)]" : "border-line bg-white hover:border-[#b9c6d8]"}`}>
                  <span className="text-[19px] leading-none" aria-hidden>{t.icon}</span>{t.label}
                </button>
              ))}
            </div>
            {err("deviceType") && <p className="text-[12.5px] text-stop">{err("deviceType")!.join(", ")}</p>}
          </section>
          <section className="gbox flex flex-col gap-3">
            <h2 className="font-semibold">{dt.label}</h2>
            <div className="grid gap-3 md:grid-cols-3">
              <div className={dt.extraIdLabel ? "md:col-span-2" : "md:col-span-3"}>
                <Field label={dt.idLabel} required error={err("imei")}>
                  <div className="flex gap-1">
                    <Input value={imei} onChange={(e) => setImei(e.target.value)} autoFocus placeholder={notAPhone ? dt.idLabel : "15 digits — scan the box or dial *#06#"} className="font-mono" autoComplete="off" />
                    <CameraScan label="" title={`Scan the ${dt.idLabel}`} digits={!notAPhone} onScan={setImei} />
                  </div>
                </Field>
                <div className="mt-1 min-h-5 text-[12.5px]">
                  {luhnBad && <span className="text-stop">Not a valid IMEI (check digit wrong) — check the number</span>}
                  {!luhnBad && check?.blocked && <span className="font-semibold text-stop">{check.blocked} — can&apos;t buy it again</span>}
                  {!luhnBad && !check?.blocked && check?.soldBefore && <span className="text-accent-2">We sold this device {check.soldBefore.at ? `on ${new Date(check.soldBefore.at).toLocaleDateString("en-IN", { timeZone: displayTimeZone() })}` : "before"}{check.soldBefore.customer ? ` to ${check.soldBefore.customer}` : ""}{check.soldBefore.docId ? <> (<Link href={`/sales/${check.soldBefore.docId}`} className="underline" target="_blank">{check.soldBefore.docNo}</Link>)</> : null} — you can still buy it</span>}
                  {!luhnBad && check && !check.blocked && !check.soldBefore && check.valid && <span className="text-accent-2">✓ New {notAPhone ? "number" : "IMEI"}</span>}
                </div>
              </div>
              {dt.extraIdLabel && <Field label={dt.extraIdLabel} error={err("imei2")}><Input value={imei2} onChange={(e) => setImei2(e.target.value)} className="font-mono" autoComplete="off" /></Field>}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Brand" required error={err("brand")}><Input value={brand} onChange={(e) => setBrand(e.target.value)} list="ud-brands" placeholder={(BRAND_HINTS[dt.key] ?? PHONE_BRANDS).slice(0, 2).join(", ") + "…"} /></Field>
              <Field label="Model" error={err("model")}><Input value={model} onChange={(e) => setModel(e.target.value)} list="ud-models" placeholder={dt.key === "phone" ? "iPhone 13" : "Model"} /></Field>
              {dt.specs.map((f) => {
                const core = f.key === "storage" ? [storage, setStorage] as const : f.key === "ram" ? [ram, setRam] as const : f.key === "colour" ? [colour, setColour] as const : f.key === "battery" ? [battery, setBattery] as const : null;
                const val = core ? core[0] : specs[f.key] ?? "";
                const set = (x: string) => (core ? core[1](x) : setSpecs((o) => ({ ...o, [f.key]: x })));
                const label = f.key === "battery" && dt.key !== "phone" ? f.label : f.key === "battery" ? "Battery health %" : f.label;
                return (
                  <Field key={f.key} label={f.unit && f.key !== "battery" ? `${label} (${f.unit})` : label} error={err(f.key === "battery" ? "batteryHealth" : core ? f.key : `specs.${f.key}`)}>
                    <Input value={val} onChange={(e) => set(e.target.value)} type={f.kind === "number" ? "number" : "text"} min={f.kind === "number" ? 0 : undefined} step="any"
                      list={f.kind === "pick" ? `ud-spec-${f.key}` : undefined} max={f.key === "battery" ? 100 : undefined} />
                    {f.kind === "pick" && <datalist id={`ud-spec-${f.key}`}>{(f.choices ?? []).map((c) => <option key={c} value={c} />)}</datalist>}
                  </Field>
                );
              })}
            </div>
            <datalist id="ud-brands">{[...new Set([...brands, ...(BRAND_HINTS[dt.key] ?? [])])].map((b) => <option key={b} value={b} />)}</datalist>
            <datalist id="ud-models">{[...new Set(models.filter((m) => m.type === dt.key && (!brand.trim() || m.brand.toLowerCase() === brand.trim().toLowerCase())).map((m) => m.model))].slice(0, 80).map((m) => <option key={m} value={m} />)}</datalist>
            {memory?.last && memory.last.deviceType === dt.key && (
              <div className="rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-accent-2">
                Filled from your last {brand} {model} (bought {new Date(memory.last.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() })}). Change anything that&apos;s different.
              </div>
            )}
            {dt.included.length > 0 && <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Came with</span><IncludedChips items={dt.included} value={included} onChange={setIncluded} /></div>}
            <Field label="Bought on" error={err("docDate")}><Input type="date" value={docDate} max={today} onChange={(e) => setDocDate(e.target.value)} className="!w-60" /></Field>
            {locations.length > 1 && (
              <Field label="Shop" error={err("locationId")}><Select value={locationId ?? ""} onChange={(e) => {
                const to = e.target.value ? Number(e.target.value) : null; setLocationId(to);
                const next = branchRepick(payChoices(allMethods, allAccounts, to).methods, methodId);
                if (next) { setMethodId(next.method?.id ?? null); setAccountId(null); setSplit(null); }
              }} className="!w-60">{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            )}
          </section>
          <section className="gbox flex flex-col gap-3">
            <h2 className="font-semibold">Condition</h2>
            <ConditionChecklist questions={questions} grades={settings.grades} answers={answers} onAnswers={setAnswers} grade={grade} onGrade={setGrade} />
            <Field label="Remarks"><Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Anything else about the device" /></Field>
          </section>
          <section className="gbox flex flex-col gap-2">
            <h2 className="font-semibold">Before you pay</h2>
            <Checkbox label={`Data wiped and the seller's accounts removed${dt.requireWipe ? " (required)" : ""}`} checked={wiped} onChange={(e) => setWiped(e.target.checked)} />
            {err("wiped") && <p className="text-[12.5px] text-stop">{err("wiped")!.join(", ")}</p>}
            {dt.stolenCheck && <Checkbox label="Checked it isn't reported stolen (CEIR / police)" checked={stolenChecked} onChange={(e) => setStolenChecked(e.target.checked)} />}
          </section>
          <section className="gbox flex flex-col gap-2">
            <h2 className="font-semibold">Photos</h2>
            <PhotoPicker label="Front, back and sides of the device" files={photos} onChange={setPhotos} multiple />
            <p className="text-[12px] text-ink-soft">Saved with the device after you save the buy. More can be added on the device&apos;s page.</p>
          </section>
        </div>
      </EditorLayout>
    </form>
  );
}
