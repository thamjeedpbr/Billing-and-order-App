"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { asPayments } from "@/lib/payments/multi-pay";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createJobsAction, customerItemsAction, imeiInfoAction } from "@/app/(app)/repairs/actions";
import { uploadAttachmentAction } from "@/lib/attachment-actions";
import type { CustomerOption } from "@/lib/services/sale-options";
import { chipsFor, PRIORITIES, PRIORITY_LABEL, type RepairPriority, type RepairSettings } from "@/lib/services/repair-settings";
import { Alert, Badge, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { CustomerPicker } from "@/components/sales/CustomerPicker";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { SignaturePad, saveSignature, type PadHandle } from "@/components/shared/Signature";
import { displayTimeZone } from "@/lib/format";
import { ChipPicker, PatternLock } from "./IntakeBits";
import { ItemFields, ItemTypePicker } from "./ItemFields";

type ImeiInfo = Awaited<ReturnType<typeof imeiInfoAction>>;
type Device = {
  key: number; imei: string; imei2: string; brand: string; model: string; colour: string; productId: number | null;
  problems: string[]; description: string; accessoriesIn: string[]; risks: string[]; condition: Record<string, boolean | null>;
  lockType: "none" | "pin" | "password" | "pattern"; lockSecret: string; estimate: string; notes: string; info: ImeiInfo | null; photos: File[];
  intakeWarranty: boolean; intakeWarrantyNote: string; intakeWarrantyUntil: string;
  /** the one warranty check: treat as a warranty job when it applies; "came back" from an earlier closed job (lock kept) */
  warrantyClaim: boolean; cameBackFromJobId: number | null; cameBackFromJobNo: string; keepLock: boolean;
  /** docs/30 §2 */
  deviceType: string; itemDetails: Record<string, string>; missingItems: string[]; priority: RepairPriority; promisedAt: string; technicianId: string;
};
type PastItem = Awaited<ReturnType<typeof customerItemsAction>>[number];
/** the kind of item taken in last on this browser: a garage opens on Car, a phone shop on Phone */
const LAST_ITEM = "repair-item-type";

/** Phone photos are 3–12 MB: shrink to 1600 px JPEG before upload (same as the shared Attachments box). */
async function shrink(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 400_000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.82));
    return blob ? new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}
let seq = 1;
const blank = (deviceType: string): Device => ({ key: seq++, promisedAt: "", technicianId: "", imei: "", imei2: "", brand: "", model: "", colour: "", productId: null, problems: [], description: "", accessoriesIn: [], risks: [], condition: {}, lockType: "none", lockSecret: "", estimate: "", notes: "", info: null, photos: [], intakeWarranty: false, intakeWarrantyNote: "", intakeWarrantyUntil: "", warrantyClaim: true, cameBackFromJobId: null, cameBackFromJobNo: "", keepLock: false, deviceType, itemDetails: {}, missingItems: [], priority: "normal" });
const LOCKS = [["none", "None"], ["pin", "PIN"], ["password", "Password"], ["pattern", "Pattern"]] as const;

/**
 * New job (modules/repair.md §1): customer, one card per item — a phone, a car, a fridge… The kind of item decides its
 * fields and lists (repair-items.ts). Its number is looked up (our sale + warranty, earlier jobs); then problems,
 * accessories, risks, condition checklist, lock, estimate), promised time, technician and an advance.
 * Ctrl+S saves, Esc goes back. "+ Another device" puts several devices in one batch.
 */
export function NewJobForm({ customers: initialCustomers, locations, users, methods, accounts, defaultLocationId, settings, sym, canAssign, defaultTechnicianId, canPrint, canBackdate = false, canLearnChips = false, suggestions, agents = [] }: {
  customers: CustomerOption[]; locations: Array<{ id: number; name: string }>; users: Array<{ id: number; name: string }>;
  methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; defaultLocationId: number | null; settings: RepairSettings; sym: string;
  canAssign: boolean; defaultTechnicianId: number | null; canPrint: boolean;
  /** repair.backdate: the intake date can be set in the past */ canBackdate?: boolean;
  /** repair.settings: typed chips join the settings lists */ canLearnChips?: boolean;
  /** brands and models typed on earlier jobs (datalist) */ suggestions?: { brands: string[]; models: Array<{ brand: string; model: string }> };
  /** staff who can earn commission on the job (commissions module on, agent mode not "logged in user") */ agents?: Array<{ id: number; name: string }>;
}) {
  const router = useRouter();
  const [customers, setCustomers] = useState(initialCustomers);
  const [contactId, setContactId] = useState("");
  const [locationId, setLocationId] = useState(String(defaultLocationId ?? ""));
  const [technicianId, setTechnicianId] = useState(defaultTechnicianId ? String(defaultTechnicianId) : "");
  const [promisedAt, setPromisedAt] = useState("");
  const [receivedAt, setReceivedAt] = useState("");
  const [waUpdates, setWaUpdates] = useState(true);
  const [agentId, setAgentId] = useState("");
  const types = settings.itemTypes.filter((t) => t.on);
  const [devices, setDevices] = useState<Device[]>(() => [blank(types[0]!.key)]);
  useEffect(() => {
    let last: string | null = null; try { last = localStorage.getItem(LAST_ITEM); } catch { /* private mode */ }
    if (!last || !types.some((t) => t.key === last)) return;
    const t = setTimeout(() => setDevices((ds) => (ds.length === 1 && !ds[0]!.imei && !ds[0]!.brand && !ds[0]!.problems.length ? [{ ...ds[0]!, deviceType: last! }] : ds)), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // what the picked customer brought in before: one tap fills the item
  const [past, setPast] = useState<{ contactId: string; items: PastItem[] }>({ contactId: "", items: [] });
  useEffect(() => {
    if (!contactId) return;
    let on = true;
    customerItemsAction(Number(contactId)).then((items) => on && setPast({ contactId, items }), () => undefined);
    return () => { on = false; };
  }, [contactId]);
  const pastItems = past.contactId === contactId ? past.items : [];
  /** another kind of item: its own fields and lists start clean, what was typed about the item stays */
  const setType = (d: Device, key: string) => {
    if (key === d.deviceType) return;
    try { localStorage.setItem(LAST_ITEM, key); } catch { /* private mode */ }
    const keep = (xs: string[], list: string[]) => xs.filter((x) => list.includes(x)); const L = chipsFor(settings, key);
    set(d.key, { deviceType: key, itemDetails: {}, problems: keep(d.problems, L.problems), accessoriesIn: keep(d.accessoriesIn, L.accessories), missingItems: keep(d.missingItems, L.missing), risks: keep(d.risks, L.risks),
      condition: Object.fromEntries(Object.entries(d.condition).filter(([q]) => L.conditions.includes(q))), ...(L.type.lock ? {} : { lockType: "none" as const, lockSecret: "" }) });
  };
  const money = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [adv, setAdv] = useState({ amount: "", methodId: String(money[0]?.id ?? ""), accountId: "", ref: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [printAfter, setPrintAfter] = useState(false);
  const pad = useRef<PadHandle>(null);

  const set = (key: number, patch: Partial<Device>) => setDevices((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const method = money.find((m) => String(m.id) === adv.methodId);
  const methodAccounts = method ? getAccountsForMethod(method, accounts) : [];

  const lookup = async (d: Device) => {
    if (d.imei.replace(/[^a-z0-9]/gi, "").length < 5) { set(d.key, { info: null }); return; }
    const info = await imeiInfoAction(d.imei);
    // an item we know: fill what is still empty from its last job, or from our own sale
    const j = info?.jobs[0];
    setDevices((ds) => ds.map((x) => x.key !== d.key ? x : { ...x, info,
      ...(j && !x.brand && !x.model ? { deviceType: types.some((t) => t.key === j.deviceType) ? j.deviceType : x.deviceType, brand: j.brand ?? "", model: j.model ?? "", colour: x.colour || (j.colour ?? ""), imei2: x.imei2 || (j.imei2 ?? ""), itemDetails: { ...still(j.deviceType, j.itemDetails), ...x.itemDetails } } : {}),
      ...(info?.sold && !x.productId ? { productId: info.sold.productId, ...(j ? {} : { model: x.model || info.sold.productName }) } : {}) }));
  };
  /** of an earlier job's details, those that don't change from visit to visit (the engine no., not the kilometres) */
  const still = (key: string, v: Record<string, string> | null) => Object.fromEntries(chipsFor(settings, key).type.fields.filter((f) => v?.[f.key] && f.kind !== "number" && f.key !== "fuel_level").map((f) => [f.key, v![f.key]!]));
  const fillFrom = (d: Device, p: PastItem) => {
    const next = { ...d, deviceType: types.some((t) => t.key === p.deviceType) ? p.deviceType : d.deviceType, imei: p.imei, imei2: p.imei2, brand: p.brand, model: p.model, colour: p.colour, itemDetails: still(p.deviceType, p.itemDetails) };
    set(d.key, next); if (p.imei) void lookup(next);
  };

  const advWrong = !!splitProblem(split, Number(adv.amount) || 0, sym);
  const submit = (e: FormEvent) => {
    e.preventDefault(); setError(null);
    if (!contactId) { setError("Pick the customer"); return; }
    const amount = Number(adv.amount || 0);
    start(async () => {
      const r = await createJobsAction({
        contactId: Number(contactId), locationId: locationId || null, technicianId: technicianId || null, promisedAt: promisedAt || null, receivedAt: receivedAt || null, commissionAgentId: agentId || null,
        devices: devices.map((d) => ({ itemDetails: d.itemDetails, imei: d.imei, imei2: d.imei2, brand: d.brand, model: d.model, colour: d.colour, productId: d.productId, problems: d.problems, description: d.description, accessoriesIn: d.accessoriesIn, risks: d.risks, condition: d.condition,
          lockType: d.lockType, lockSecret: d.lockType === "none" ? null : d.lockSecret, estimate: d.estimate || null, notes: d.notes, waUpdates,
          intakeWarranty: d.intakeWarranty, intakeWarrantyNote: d.intakeWarranty ? d.intakeWarrantyNote : null, intakeWarrantyUntil: d.intakeWarranty ? d.intakeWarrantyUntil : null,
          warrantyClaim: d.warrantyClaim, cameBackFromJobId: d.cameBackFromJobId, keepLock: d.keepLock, deviceType: d.deviceType, missingItems: d.missingItems, priority: d.priority, ...(devices.length > 1 ? { promisedAt: d.promisedAt || null, technicianId: d.technicianId || null } : {}) })),
        advance: split ? asPayments(split) : amount > 0 ? [{ paymentMethodId: Number(adv.methodId), accountId: adv.accountId ? Number(adv.accountId) : null, amount, referenceNo: adv.ref || null, tendered: null }] : [],
      });
      if (!r.ok) { setError(r.error.message + (r.error.fieldErrors ? ` (${Object.keys(r.error.fieldErrors).join(", ")})` : "")); return; }
      toast(r.data.jobNos.length > 1 ? `Jobs ${r.data.jobNos.join(", ")} saved` : `Job ${r.data.jobNos[0]} saved`);
      // "before" photos go up once the job exists (an upload failure never loses the job — add them again on the job page)
      let failed = 0;
      for (const [i, dv] of devices.entries()) {
        const jobId = r.data.ids[i];
        if (!jobId) continue;
        for (const f of dv.photos) {
          const up = await uploadAttachmentAction({ entity: "repair_job", entityId: jobId, kind: "before", file: await shrink(f) });
          if (!up.ok) failed++;
        }
      }
      // the customer's signature (optional) goes on every job of the batch
      const sig = await pad.current?.toFile("intake");
      if (sig) for (const jobId of r.data.ids) { const up = await saveSignature("repair_job", jobId, sig); if (!up.ok) failed++; }
      if (failed) toast(`${failed} photo${failed > 1 ? "s" : ""} could not be saved — add them on the job page`, "error");
      if (printAfter) window.open(`/repairs/${r.data.ids[0]}/card`, "_blank", "noopener");
      router.push(`/repairs/${r.data.ids[0]}`);
    });
  };

  const totalEstimate = devices.reduce((a, d) => a + Number(d.estimate || 0), 0);
  return (
    <form onSubmit={submit} data-hotkey-form className="contents">
      <EditorLayout backHref="/repairs" title="New repair job" subtitle={devices.length > 1 ? `${devices.length} items in one batch` : "Take an item in"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <div className="max-sm:hidden"><SideSection title="Customer">
            <CustomerPicker searchKind="repair" customers={customers} value={contactId} onChange={(id) => setContactId(id)} onAdded={(c) => setCustomers((cs) => [c, ...cs])} sym={sym} autoOpen />
          </SideSection></div>
          <SideSection title="When and who">
            {locations.length > 1 && <Field label="Shop"><Select value={locationId} onChange={(e) => setLocationId(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
            <Field label="Promised date and time" hint={!promisedAt && devices.some((d) => d.priority !== "normal") ? "Empty = from the priority (Settings › Repair)" : undefined}><Input type="datetime-local" value={promisedAt} onChange={(e) => setPromisedAt(e.target.value)} /></Field>
            {canBackdate && <Field label="Received on" hint="Leave empty for now — set it only for an item that came in earlier"><Input type="datetime-local" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} /></Field>}
            <Field label="Technician">
              <Select value={technicianId} onChange={(e) => setTechnicianId(e.target.value)} disabled={!canAssign}>
                <option value="">— nobody yet —</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </Field>
          </SideSection>
          {agents.length > 0 && <SideSection title="Commission">
            <Field label="Brought in by" hint="Earns the commission on this job"><Select value={agentId} onChange={(e) => setAgentId(e.target.value)}><option value="">— nobody —</option>{agents.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          </SideSection>}
          <SideSection title="Updates">
            <Checkbox label="Send updates on WhatsApp" checked={waUpdates} onChange={(e) => setWaUpdates(e.target.checked)} />
            <p className="text-[12px] text-ink-soft">The customer gets automatic status messages (when switched on in Settings › Messaging).</p>
          </SideSection>
          <SideSection title="Customer signature" hint="Optional — printed on the job card">
            <SignaturePad ref={pad} height={120} />
          </SideSection>
          <SideSection title="Advance" hint={totalEstimate > 0 ? `Estimate ${fmt(totalEstimate, sym)}` : undefined}>
            <Field label="Amount"><Input type="number" step="any" min="0" value={adv.amount} onChange={(e) => setAdv({ ...adv, amount: e.target.value })} placeholder="0" /></Field>
            <MultiPayField split={split} total={String(Number(adv.amount) || 0)} sym={sym} methods={money} accounts={accounts}
              onSplit={(l, sum) => { setSplit(l); if (l && !(Number(adv.amount) > 0)) setAdv({ ...adv, amount: sum }); }} />
            {!split && Number(adv.amount) > 0 && <>
              <div className="flex flex-wrap gap-1.5">{money.map((m) => <Choice key={m.id} on={String(m.id) === adv.methodId} onClick={() => setAdv({ ...adv, methodId: String(m.id), accountId: "" })}>{m.name}</Choice>)}</div>
              {methodAccounts.length > 1 && <Field label="Into account"><Select value={adv.accountId} onChange={(e) => setAdv({ ...adv, accountId: e.target.value })}><option value="">Default</option>{methodAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
              {method && method.kind !== "cash" && <Field label="Reference"><Input value={adv.ref} onChange={(e) => setAdv({ ...adv, ref: e.target.value })} placeholder="UPI / card ref" /></Field>}
              <p className="text-[12px] text-ink-soft">Kept in the customer&apos;s wallet and taken off the bill at delivery.</p>
            </>}
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          {error && <Alert>{error}</Alert>}
          <div className="grid grid-cols-5 gap-2">
            <LinkButton href="/repairs" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton>
            <Button type="submit" disabled={pending || advWrong} hotkey="Ctrl+S" onClick={() => setPrintAfter(false)} className="col-span-3">{pending ? "Saving…" : devices.length > 1 ? `Save ${devices.length} jobs` : "Save job"}</Button>
          </div>
          {canPrint && <Button type="submit" variant="secondary" disabled={pending || advWrong} onClick={() => setPrintAfter(true)}>Save &amp; print job card</Button>}
        </div>}>
        <div className="flex flex-col gap-3">
          {/* phones: who it belongs to comes first (the side panel sits under the item there) */}
          <section className="gbox flex flex-col gap-2 sm:hidden"><h2 className="text-[15px] font-semibold">Customer</h2>
            <CustomerPicker searchKind="repair" customers={customers} value={contactId} onChange={(id) => setContactId(id)} onAdded={(c) => setCustomers((cs) => [c, ...cs])} sym={sym} />
          </section>
          {devices.map((d, i) => { const L = chipsFor(settings, d.deviceType); return (
            <section key={d.key} className="gbox flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-semibold">{devices.length > 1 ? `Item ${i + 1}` : "What came in?"}</h2>
                {d.info?.sold && <Badge tone={d.info.sold.inWarranty ? "blue" : "neutral"}>{d.info.sold.inWarranty ? `Warranty till ${d.info.sold.warrantyUntil}` : "Sold by us — warranty over"}</Badge>}
                <span className="flex-1" />
                {devices.length > 1 && <Button type="button" variant="ghost" onClick={() => setDevices((ds) => ds.filter((x) => x.key !== d.key))}>Remove</Button>}
              </div>
              {pastItems.length > 0 && !d.imei && !d.brand && !d.model && (
                <div className="flex flex-col gap-1.5 rounded-[10px] bg-brand-soft p-2.5">
                  <span className="text-[13px] font-medium text-accent-2">Brought in before — tap to fill</span>
                  <div className="flex flex-wrap gap-1.5">{pastItems.map((p) => { const t = chipsFor(settings, p.deviceType).type; return <Choice key={p.id} on={false} onClick={() => fillFrom(d, p)}>{t.icon} {[p.brand, p.model].filter(Boolean).join(" ") || t.label}{p.imei && <span className="font-mono text-[12px] font-normal text-ink-soft">{p.imei}</span>}</Choice>; })}</div>
                </div>
              )}
              <ItemTypePicker types={types} value={d.deviceType} onChange={(key) => setType(d, key)} />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="w-full text-[13.5px] font-medium text-ink-soft sm:w-auto">Priority</span>
                {PRIORITIES.map((p) => <Choice key={p} on={d.priority === p} onClick={() => set(d.key, { priority: p })}>{PRIORITY_LABEL[p]}</Choice>)}
              </div>
              {devices.length > 1 && <div className="grid grid-cols-2 gap-3">
                <Field label="Promised (this item)"><Input type="datetime-local" value={d.promisedAt} onChange={(e) => set(d.key, { promisedAt: e.target.value })} /></Field>
                {canAssign && <Field label="Technician (this item)"><Select value={d.technicianId} onChange={(e) => set(d.key, { technicianId: e.target.value })}><option value="">Same as the others</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>}
              </div>}
              {d.priority === "express" && settings.priority.expressCharge > 0 && <p className="text-[12.5px] text-ink-soft">Express charge {fmt(settings.priority.expressCharge, sym)} — add it as a labour line on the job.</p>}
              <ItemFields type={L.type} v={d} set={(p) => set(d.key, p)} onId={(id) => void lookup({ ...d, imei: id })} suggestions={suggestions} autoFocus={i === 0} />
              {d.info?.sold && <p className="text-[12.5px] text-ink-soft">We sold this item: <b className="text-ink">{d.info.sold.productName}</b>{d.info.sold.soldAt ? ` on ${new Date(d.info.sold.soldAt).toLocaleDateString("en-IN", { timeZone: displayTimeZone() })}` : ""}.</p>}
              {d.info && (
                <div className={`flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-[13px] ${d.info.warranty ? "bg-brand-soft text-accent-2" : "bg-zebra text-ink-soft"}`}>
                  <span className="min-w-0 flex-1 font-medium">{d.info.warrantyText}</span>
                  {d.info.warranty && <Checkbox label="Warranty job" checked={d.warrantyClaim} onChange={(e) => set(d.key, { warrantyClaim: e.target.checked })} />}
                </div>
              )}
              {!!d.info?.jobs.length && (
                <div className="flex flex-col gap-1 text-[12.5px] text-ink-soft">
                  <span>Been in before:</span>
                  {d.info.jobs.map((j) => (
                    <div key={j.id} className="flex flex-wrap items-center gap-2">
                      <Link href={`/repairs/${j.id}`} target="_blank" className="font-semibold text-accent hover:underline">{j.jobNo}</Link>
                      <span>{[j.brand, j.model].filter(Boolean).join(" ")}{j.problems.length ? ` · ${j.problems.join(", ")}` : ""}{j.inWarranty ? " · under repair warranty" : ""}</span>
                      {j.closed && (d.cameBackFromJobId === j.id
                        ? <Button type="button" variant="ghost" className="!h-7" onClick={() => set(d.key, { cameBackFromJobId: null, cameBackFromJobNo: "", keepLock: false })}>✓ Came back — undo</Button>
                        : <Button type="button" variant="secondary" className="!h-7" onClick={() => set(d.key, { cameBackFromJobId: j.id, cameBackFromJobNo: j.jobNo, keepLock: j.hasLock, deviceType: types.some((t) => t.key === j.deviceType) ? j.deviceType : d.deviceType, brand: d.brand || j.brand || "", model: d.model || j.model || "", colour: d.colour || j.colour || "", problems: d.problems.length ? d.problems : j.problems })}>Came back</Button>)}
                    </div>
                  ))}
                  {d.cameBackFromJobId && <span className="text-ink">Linked to {d.cameBackFromJobNo} — item, problems{d.keepLock ? " and lock" : ""} copied.</span>}
                </div>
              )}
              <ChipPicker label="What's wrong" options={L.problems} value={d.problems} onChange={(v) => set(d.key, { problems: v })} canLearn={canLearnChips} />
              <Field label="Description"><Textarea rows={2} value={d.description} onChange={(e) => set(d.key, { description: e.target.value })} placeholder="What the customer says" /></Field>
              <ChipPicker label="Handed in with" options={L.accessories} value={d.accessoriesIn} onChange={(v) => set(d.key, { accessoriesIn: v })} canLearn={canLearnChips} />
              <ChipPicker label="Not handed in (customer kept)" options={L.missing} value={d.missingItems} onChange={(v) => set(d.key, { missingItems: v })} canLearn={false} />
              <ChipPicker label="Customer accepts" options={L.risks} value={d.risks} onChange={(v) => set(d.key, { risks: v })} canLearn={canLearnChips} />
              {L.conditions.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13.5px] font-medium text-ink-soft">Condition</span>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {L.conditions.map((q) => (
                      <div key={q} className="flex items-center gap-2 text-[14px]">
                        <span className="min-w-0 flex-1">{q}</span>
                        {([[true, "Yes"], [false, "No"]] as const).map(([v, l]) => <Choice key={l} on={d.condition[q] === v} onClick={() => set(d.key, { condition: { ...d.condition, [q]: d.condition[q] === v ? null : v } })} className="w-14">{l}</Choice>)}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {d.cameBackFromJobId && d.keepLock && d.lockType === "none" && <p className="text-[12.5px] text-ink-soft md:col-span-3">The lock from {d.cameBackFromJobNo} is kept. <button type="button" className="text-accent hover:underline" onClick={() => set(d.key, { keepLock: false })}>Don&apos;t keep it</button></p>}
                {L.type.lock && <Field label="Screen lock">
                  <div className="flex gap-1">{LOCKS.map(([v, l]) => <Choice key={v} on={d.lockType === v} onClick={() => set(d.key, { lockType: v })} className="flex-1">{l}</Choice>)}</div>
                </Field>}
                {d.lockType === "pattern" && <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Pattern — saved encrypted, never printed</span><PatternLock value={d.lockSecret} onChange={(v) => set(d.key, { lockSecret: v })} /></div>}
                {d.lockType !== "none" && d.lockType !== "pattern" && <Field label={d.lockType === "pin" ? "PIN" : "Password"} hint="Saved encrypted — never printed">
                  <Input value={d.lockSecret} onChange={(e) => set(d.key, { lockSecret: e.target.value })} autoComplete="off" />
                </Field>}
                <Field label="Estimate"><Input type="number" step="any" min="0" value={d.estimate} onChange={(e) => set(d.key, { estimate: e.target.value })} placeholder="0" /></Field>
              </div>
              <div className="flex flex-col gap-2">
                <Checkbox label="Under warranty (customer's own — brand / shop warranty)" checked={d.intakeWarranty} onChange={(e) => set(d.key, { intakeWarranty: e.target.checked })} />
                {d.intakeWarranty && <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_180px]">
                  <Field label="Warranty details"><Input value={d.intakeWarrantyNote} onChange={(e) => set(d.key, { intakeWarrantyNote: e.target.value })} placeholder="Brand warranty, bill seen" maxLength={300} /></Field>
                  <Field label="Warranty till"><Input type="date" value={d.intakeWarrantyUntil} onChange={(e) => set(d.key, { intakeWarrantyUntil: e.target.value })} /></Field>
                </div>}
              </div>
              <Field label="Staff note (not shown to the customer)"><Input value={d.notes} onChange={(e) => set(d.key, { notes: e.target.value })} /></Field>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-medium text-ink-soft">Photos (before)</span>
                <label className="cursor-pointer rounded-md border border-line bg-white px-2.5 py-1 text-[13px] font-medium hover:bg-sel">
                  Camera / file
                  <input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ""; set(d.key, { photos: [...d.photos, ...fs].slice(0, 10) }); }} />
                </label>
                {d.photos.map((p, k) => (
                  <span key={k} className="flex items-center gap-1 rounded bg-zebra px-1.5 py-0.5 text-[12px]">{p.name.slice(0, 18)}<button type="button" aria-label="Remove photo" className="text-red-700" onClick={() => set(d.key, { photos: d.photos.filter((_, j) => j !== k) })}>✕</button></span>
                ))}
                {!d.photos.length && <span className="text-[12px] text-ink-soft">Saved on the job after Save</span>}
              </div>
            </section>
          ); })}
          <Button type="button" variant="secondary" onClick={() => setDevices((ds) => [...ds, blank(ds[ds.length - 1]!.deviceType)])} className="self-start max-sm:self-stretch">+ Another item</Button>
        </div>
      </EditorLayout>
    </form>
  );
}
