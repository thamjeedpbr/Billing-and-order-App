"use client";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import { useCameraPhoto } from "@/components/shared/CameraPhoto";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { asPayments } from "@/lib/payments/multi-pay";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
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
import { displayTimeZone, fmtDate } from "@/lib/format";
import { Icon } from "@/components/shell/icons";
import { PatternLock } from "./IntakeBits";
import { SuggestTags } from "./SuggestFields";
import { ItemFields, ItemTypePicker } from "./ItemFields";
import { useCatalog } from "./BrandModelFields";
import { issuePrice, JobChargesBox, labourFree, NO_PICKS, useJobCharges, type ChargePicks } from "./JobCharges";
import type { BrandCatalog } from "@/lib/services/repair";
import { BATCH_MAX, type ImportItem } from "@/lib/repair-import-shape";

const RepairItemsImport = dynamic(() => import("./RepairItemsImport").then((m) => m.RepairItemsImport), { ssr: false });

type ImeiInfo = Awaited<ReturnType<typeof imeiInfoAction>>;
type Device = {
  key: number; imei: string; imei2: string; brand: string; model: string; colour: string; refNo: string; productId: number | null;
  problems: string[]; description: string; accessoriesIn: string[]; risks: string[]; condition: Record<string, boolean | null>;
  lockType: "none" | "pin" | "password" | "pattern"; lockSecret: string; estimate: string; notes: string; info: ImeiInfo | null; photos: File[];
  intakeWarranty: boolean; intakeWarrantyNote: string; intakeWarrantyUntil: string;
  /** the one warranty check: treat as a warranty job when it applies; "came back" from an earlier closed job (lock kept) */
  warrantyClaim: boolean; cameBackFromJobId: number | null; cameBackFromJobNo: string; keepLock: boolean;
  /** docs/30 §2 */
  deviceType: string; itemDetails: Record<string, string>; missingItems: string[]; priority: RepairPriority; promisedAt: string; technicianId: string;
  /** charges of Repair prices ticked for this item */ charges: ChargePicks;
};
type PastItem = Awaited<ReturnType<typeof customerItemsAction>>[number];
/** the kind of item taken in last on this browser: a garage opens on Car, a phone shop on Phone */
const PRINT_AFTER = "repair.print-after";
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
const blank = (deviceType: string): Device => ({ key: seq++, charges: NO_PICKS, promisedAt: "", technicianId: "", imei: "", imei2: "", brand: "", model: "", colour: "", refNo: "", productId: null, problems: [], description: "", accessoriesIn: [], risks: [], condition: {}, lockType: "none", lockSecret: "", estimate: "", notes: "", info: null, photos: [], intakeWarranty: false, intakeWarrantyNote: "", intakeWarrantyUntil: "", warrantyClaim: true, cameBackFromJobId: null, cameBackFromJobNo: "", keepLock: false, deviceType, itemDetails: {}, missingItems: [], priority: "normal" });
/** "Copy this item": the same kind, make and fault; what belongs to one unit only (numbers, lock, photos, warranty) starts empty */
const copyOf = (d: Device): Device => ({ ...blank(d.deviceType), brand: d.brand, model: d.model, colour: d.colour, problems: d.problems, description: d.description, accessoriesIn: d.accessoriesIn, missingItems: d.missingItems, risks: d.risks, estimate: d.estimate, charges: d.charges, notes: d.notes, priority: d.priority, promisedAt: d.promisedAt, technicianId: d.technicianId });
/** how many of the "Additional information" of an item are filled in */
const filled = (d: Device) => [d.imei2, ...Object.values(d.itemDetails), d.accessoriesIn.length, d.missingItems.length, d.risks.length, Object.values(d.condition).some((v) => v != null), d.lockType !== "none" || d.keepLock, d.priority !== "normal"].filter(Boolean).length;
/** a headed part of the item card, under a line */
const Part = ({ icon, title, children }: { icon: string; title: string; children: ReactNode }) => (
  <div className="-mx-4 flex flex-col gap-3 border-t border-line-soft px-4 pt-3"><h3 className="flex items-center gap-2 text-[15px] font-semibold"><Icon name={icon} className="h-[18px] w-[18px] text-accent" />{title}</h3>{children}</div>
);
const LOCKS = [["none", "None"], ["pin", "PIN"], ["password", "Password"], ["pattern", "Pattern"]] as const;

/**
 * New job (modules/repair.md §1), laid out like Quikpair's New Repair: one card per item — a phone, a car, a fridge… —
 * with what every job needs, "+ Additional information" folded, photos, warranty and pricing, and who does it by when.
 * The kind of item decides its fields and lists (repair-items.ts). The side panel has the customer, the items and the
 * estimated total. With several items (one batch) the one being worked on is open, the others fold to a line, and
 * technician and date are the same for all or each item's own.
 * Ctrl+S saves, Esc goes back, F2 adds an item, F4 picks the customer.
 */
export function NewJobForm({ customers: initialCustomers, locations, users, methods: allMethods, accounts: allAccounts, defaultLocationId, settings, sym, canAssign, defaultTechnicianId, canPrint, canBackdate = false, canLearnChips = false, canEditPrice = false, suggestions, catalog: initialCatalog, agents = [] }: {
  customers: CustomerOption[]; locations: Array<{ id: number; name: string }>; users: Array<{ id: number; name: string }>;
  methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; defaultLocationId: number | null; settings: RepairSettings; sym: string;
  canAssign: boolean; defaultTechnicianId: number | null; canPrint: boolean;
  /** repair.backdate: the intake date can be set in the past */ canBackdate?: boolean;
  /** repair.settings: typed chips join the settings lists */ canLearnChips?: boolean;
  /** repair.edit_price: the amounts of the charges can be changed */ canEditPrice?: boolean;
  /** brands and models typed on earlier jobs */ suggestions?: { brands: string[]; models: Array<{ brand: string; model: string }> };
  /** Repairs › Repair prices' brands and models, and whether only they may be used */ catalog: BrandCatalog;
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
  const catalog = useCatalog(initialCatalog);
  const charges = useJobCharges(Number(contactId) || null, Number(locationId) || null, devices);
  /** a warranty job whose labour is free: its charges cost nothing */
  const freeLabour = (d: Device) => d.warrantyClaim && labourFree(settings, d.info?.warranty?.kind);
  /** the estimate typed, else what the ticked charges come to */
  const est = (d: Device) => (d.estimate !== "" ? Number(d.estimate) || 0 : charges.sum(d, freeLabour(d)));
  /** the item being worked on (null = all folded), and the items whose "More options" are out */
  const [openKey, setOpenKey] = useState<number | null>(() => devices[0]!.key);
  const [more, setMore] = useState<number[]>([]);
  /** one technician and date for every item, or each item its own */
  const [each, setEach] = useState(false);
  const perItem = each && devices.length > 1;
  const techOf = (d: Device) => (perItem ? d.technicianId : technicianId);
  const techName = (id: string) => users.find((u) => String(u.id) === id)?.name;
  const cards = useRef(new Map<number, HTMLElement>());
  const show = (key: number) => { setOpenKey(key); setTimeout(() => cards.current.get(key)?.scrollIntoView({ block: "start", behavior: "smooth" }), 0); };
  const add = (d: Device) => { setDevices((ds) => [...ds, d]); show(d.key); };
  const addNew = () => { const last = devices[devices.length - 1]!; add({ ...blank(last.deviceType), technicianId: last.technicianId, promisedAt: last.promisedAt }); };
  const remove = (key: number) => {
    const at = devices.findIndex((x) => x.key === key), rest = devices.filter((x) => x.key !== key);
    if (rest.length === 1 && each) { setTechnicianId(rest[0]!.technicianId); setPromisedAt(rest[0]!.promisedAt); setEach(false); }
    setDevices(rest); setOpenKey((k) => (k === key || rest.length === 1 ? rest[Math.min(at, rest.length - 1)]!.key : k));
  };
  /** to "Each item": every item starts with the technician and date picked for all */
  const splitTech = (on: boolean) => {
    if (on && !each) setDevices((ds) => ds.map((d) => ({ ...d, technicianId, promisedAt })));
    if (!on && each) { const d = devices.find((x) => x.key === openKey) ?? devices[0]!; setTechnicianId(d.technicianId); setPromisedAt(d.promisedAt); }
    setEach(on);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F4" || e.altKey || document.querySelector("dialog[open], [aria-modal='true']")) return;
      const b = [...document.querySelectorAll<HTMLElement>("[data-pick-customer] button")].find((x) => x.offsetParent);
      if (b) { e.preventDefault(); b.click(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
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
  // a branch with its own payment accounts shows only its ways of paying
  const { methods, accounts } = payChoices(allMethods, allAccounts, Number(locationId) || null);
  const money = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [adv, setAdv] = useState({ amount: "", methodId: String(money[0]?.id ?? ""), accountId: "", ref: "" });
  const pickLocation = (v: string) => {
    setLocationId(v);
    const next = branchRepick(payChoices(allMethods, allAccounts, Number(v) || null).methods.filter((m) => m.kind !== "credit" && m.code !== "credit"), adv.methodId);
    if (next) { setAdv({ ...adv, methodId: String(next.method?.id ?? ""), accountId: "" }); setSplit(null); }
  };
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // what "Create & print" prints, remembered on this device
  const [printAfter, setPrintAfter] = useState(false);
  const [prints, setPrints] = useState({ card: true, sticker: false, copies: 1 });
  useEffect(() => {
    const t = setTimeout(() => { try {
      const p = JSON.parse(localStorage.getItem(PRINT_AFTER) ?? "null") as Partial<typeof prints> | null;
      if (p) setPrints({ card: p.card !== false, sticker: !!p.sticker, copies: Math.min(Math.max(Math.floor(Number(p.copies)) || 1, 1), 20) });
    } catch { /* private mode */ } }, 0);
    return () => clearTimeout(t);
  }, []);
  const setPrint = (p: Partial<typeof prints>) => { const next = { ...prints, ...p }; setPrints(next); try { localStorage.setItem(PRINT_AFTER, JSON.stringify(next)); } catch { /* private mode */ } };
  const printWhat = [prints.card && "job card", prints.sticker && "sticker"].filter(Boolean).join(" and ");
  const pad = useRef<PadHandle>(null);

  const { intercept, camera } = useCameraPhoto();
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
      ...(info?.sold && !x.productId ? { productId: info.sold.productId, ...(j || catalog.only ? {} : { model: x.model || info.sold.productName }) } : {}) }));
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
    const wrong = devices.find((d) => charges.bad(d));
    if (wrong) { show(wrong.key); setError("Type an amount for each ticked charge, or untick it"); return; }
    const amount = Number(adv.amount || 0);
    start(async () => {
      const r = await createJobsAction({
        contactId: Number(contactId), locationId: locationId || null, technicianId: perItem ? null : technicianId || null, promisedAt: perItem ? null : promisedAt || null, receivedAt: receivedAt || null, commissionAgentId: agentId || null,
        devices: devices.map((d) => ({ itemDetails: d.itemDetails, imei: d.imei, imei2: d.imei2, brand: d.brand, model: d.model, colour: d.colour, refNo: d.refNo, productId: d.productId, problems: d.problems, description: d.description, accessoriesIn: d.accessoriesIn, risks: d.risks, condition: d.condition,
          lockType: d.lockType, lockSecret: d.lockType === "none" ? null : d.lockSecret, estimate: d.estimate || null, charges: charges.send(d), notes: d.notes, waUpdates,
          intakeWarranty: d.intakeWarranty, intakeWarrantyNote: d.intakeWarranty ? d.intakeWarrantyNote : null, intakeWarrantyUntil: d.intakeWarranty ? d.intakeWarrantyUntil : null,
          warrantyClaim: d.warrantyClaim, cameBackFromJobId: d.cameBackFromJobId, keepLock: d.keepLock, deviceType: d.deviceType, missingItems: d.missingItems, priority: d.priority, ...(perItem ? { promisedAt: d.promisedAt || null, technicianId: d.technicianId || null } : {}) })),
        advance: split ? asPayments(split) : amount > 0 ? [{ paymentMethodId: Number(adv.methodId), accountId: adv.accountId ? Number(adv.accountId) : null, amount, referenceNo: adv.ref || null, tendered: null }] : [],
      });
      if (!r.ok) {
        const bad = Object.keys(r.error.fieldErrors ?? {});
        const at = bad.map((k) => /^devices\.(\d+)\./.exec(k)?.[1]).find((x) => x != null);
        if (at != null && devices[Number(at)]) show(devices[Number(at)]!.key); // show the item with the mistake
        setError(r.error.message + (bad.length && r.error.message.startsWith("Please check") ? ` (${bad.join(", ")})` : "")); return;
      }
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
      // one window: with both ticked the job card page goes on to the stickers (a browser blocks a second window)
      if (printAfter && printWhat) window.open(prints.card ? `/repairs/${r.data.ids[0]}/card${prints.sticker ? `?then=sticker&qty=${prints.copies}` : ""}` : `/repairs/${r.data.ids[0]}/sticker?qty=${prints.copies}`, "_blank", "noopener");
      router.push(`/repairs/${r.data.ids[0]}`);
    });
  };

  /** an item nothing was filled in on: the first imported one takes its place */
  const empty = (d: Device) => !d.imei && !d.brand && !d.model && !d.problems.length && !d.description && !d.refNo && !d.notes && !d.photos.length && !filled(d);
  const [importing, setImporting] = useState(false);
  const addImported = (items: ImportItem[]) => {
    const last = devices[devices.length - 1]!, fresh = items.map((x): Device => ({ ...blank(x.deviceType), ...x, technicianId: last.technicianId, promisedAt: last.promisedAt }));
    setDevices((ds) => [...ds.filter((d) => !empty(d)), ...fresh]); setImporting(false); show(fresh[0]!.key);
    toast(`${fresh.length} item${fresh.length === 1 ? "" : "s"} added from Excel`);
    // the warranty and earlier jobs of each number, one after the other
    void (async () => { for (const d of fresh) if (d.imei) await lookup(d).catch(() => undefined); })();
  };
  const nameOf = (d: Device) => [d.brand, d.model].map((x) => x.trim()).filter(Boolean).join(" ");
  const full = devices.length >= BATCH_MAX, room = BATCH_MAX - devices.filter((d) => !empty(d)).length;
  const picker = (
    <div data-pick-customer className={contactId ? "" : "rounded-[10px] border-[1.5px] border-dashed border-line p-2.5 hover:border-accent"}>
      <CustomerPicker searchKind="repair" customers={customers} value={contactId} onChange={(id) => setContactId(id)} onAdded={(c) => setCustomers((cs) => [c, ...cs])} sym={sym} />
    </div>
  );
  const totalEstimate = devices.reduce((a, d) => a + est(d), 0);
  return (
    <form onSubmit={submit} data-hotkey-form className="contents">
      {camera}
      {importing && <RepairItemsImport settings={settings} sym={sym} room={room} onAdd={addImported} onClose={() => setImporting(false)} />}
      <EditorLayout backHref="/repairs" title="New repair job" subtitle={`${devices.length} item${devices.length > 1 ? "s" : ""}`} hints={[["F2", "Add item"], ["F4", "Customer"], ["Ctrl+S", "Create"]]}
        side={<>
          <div className="max-sm:hidden"><SideSection title="Customer" hint="F4">{picker}</SideSection></div>
          <section className="flex flex-col gap-2 border-b border-line-soft p-3">
            <div className="flex items-center justify-between"><span className="text-[14px] font-semibold text-ink">Items ({devices.length})</span>
              <button type="button" data-hotkey="new" disabled={full} onClick={addNew} className="flex items-center gap-1 text-[13.5px] font-semibold text-accent hover:underline disabled:opacity-50 max-sm:min-h-11"><Icon name="plus" className="h-4 w-4" />Add item</button></div>
            {devices.map((d, i) => { const on = devices.length > 1 && d.key === openKey; return (
              <button key={d.key} type="button" onClick={() => show(d.key)} className={`flex items-start gap-2.5 rounded-lg border p-2.5 text-left hover:border-accent ${on ? "border-accent bg-brand-soft" : "border-line bg-zebra"}`}>
                <i className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[12.5px] font-semibold not-italic text-accent-2">{i + 1}</i>
                <span className="min-w-0 flex-1 leading-snug"><span className={`block truncate text-[14px] ${nameOf(d) ? "font-semibold text-ink" : "text-ink-soft"}`}>{nameOf(d) || "Brand and model not set"}</span>
                  <span className="block truncate text-[12.5px] text-ink-soft">{[`${d.problems.length} problem${d.problems.length === 1 ? "" : "s"}`, techName(techOf(d))].filter(Boolean).join(" · ")}</span></span>
                <span className="shrink-0 self-end text-[13.5px] font-semibold tabular-nums">{est(d) > 0 ? fmt(est(d), sym) : "—"}</span>
              </button>
            ); })}
          </section>
          <div className="flex items-center justify-between border-b border-line-soft p-3 text-[14px]"><span className="text-ink-soft">Estimated total</span><b className="text-[15px] tabular-nums">{fmt(totalEstimate, sym)}</b></div>
          {(locations.length > 1 || canBackdate) && <SideSection title={locations.length > 1 ? "Shop" : "Received on"}>
            {locations.length > 1 && <Select aria-label="Shop" value={locationId} onChange={(e) => pickLocation(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
            {canBackdate && <Field label={locations.length > 1 ? "Received on" : ""} hint="Leave empty for now"><Input type="datetime-local" aria-label="Received on" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} /></Field>}
          </SideSection>}
          {agents.length > 0 && <SideSection title="Commission">
            <Field label="Brought in by" hint="Earns the commission on this job"><Select value={agentId} onChange={(e) => setAgentId(e.target.value)}><option value="">— nobody —</option>{agents.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          </SideSection>}
          <SideSection title="Updates">
            <Checkbox label="Send updates on WhatsApp" checked={waUpdates} onChange={(e) => setWaUpdates(e.target.checked)} />
            <p className="text-[12px] text-ink-soft">The customer gets automatic status messages (when switched on in Settings › Messaging).</p>
          </SideSection>
          {canPrint && <SideSection title="Print after creating">
            <Checkbox label="Job card" checked={prints.card} onChange={(e) => setPrint({ card: e.target.checked })} />
            <Checkbox label="Sticker" checked={prints.sticker} onChange={(e) => setPrint({ sticker: e.target.checked })} />
            {prints.sticker && <Field label="Stickers per item"><Select value={prints.copies} onChange={(e) => setPrint({ copies: Number(e.target.value) })}>{Array.from({ length: Math.max(10, prints.copies) }, (_, i) => <option key={i + 1}>{i + 1}</option>)}</Select></Field>}
          </SideSection>}
          <SideSection title="Customer signature" hint="Optional — printed on the job card">
            <SignaturePad ref={pad} height={120} />
          </SideSection>
          <SideSection title="Advance">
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
            <Button type="submit" disabled={pending || advWrong || !contactId || charges.loading} hotkey="Ctrl+S" onClick={() => setPrintAfter(false)} className="col-span-3">{pending ? "Saving…" : devices.length > 1 ? `Create ${devices.length} jobs` : "Create job"}</Button>
          </div>
          {canPrint && <Button type="submit" variant="secondary" disabled={pending || advWrong || !contactId || charges.loading || !printWhat} onClick={() => setPrintAfter(true)}>Create &amp; print{printWhat ? ` ${printWhat}` : ""}</Button>}
          {!contactId && <p className="text-center text-[12.5px] text-ink-soft max-sm:hidden">Select a customer to continue.</p>}
        </div>}>
        <div className="flex flex-col gap-3">
          {/* phones: who it belongs to comes first (the side panel sits under the item there) */}
          <section className="gbox flex flex-col gap-2 sm:hidden"><h2 className="text-[15px] font-semibold">Customer</h2>
            {picker}
          </section>
          {devices.map((d, i) => { const L = chipsFor(settings, d.deviceType); const many = devices.length > 1, shown = !many || d.key === openKey, out = more.includes(d.key), n = filled(d);
            const sub = [d.problems.join(", "), techName(techOf(d))].filter(Boolean).join(" · "); return (
            <section key={d.key} ref={(el) => { if (el) cards.current.set(d.key, el); else cards.current.delete(d.key); }} className="gbox flex scroll-mt-3 flex-col gap-3 max-sm:scroll-mt-16">
              {many ? (
                <button type="button" aria-expanded={shown} onClick={() => setOpenKey(shown ? null : d.key)} className="-m-1 flex min-h-11 items-center gap-2.5 rounded-md p-1 text-left hover:bg-sel">
                  <i className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold not-italic ${shown ? "bg-accent text-white" : "bg-brand-soft text-accent-2"}`}>{i + 1}</i>
                  <span className="min-w-0 flex-1"><b className="block truncate text-[14.5px] font-semibold">{nameOf(d) || "New item"}</b><span className="block truncate text-[12.5px] text-ink-soft">{sub || L.type.label}</span></span>
                  {est(d) > 0 && <b className="shrink-0 text-[14px] tabular-nums">{fmt(est(d), sym)}</b>}
                  <Icon name="chevron" className={`h-4 w-4 shrink-0 text-ink-soft transition-transform ${shown ? "rotate-180" : ""}`} />
                </button>
              ) : <h2 className="text-[15px] font-semibold">Item 1</h2>}
              {shown && <>
              {d.info?.sold && <div><Badge tone={d.info.sold.inWarranty ? "blue" : "neutral"}>{d.info.sold.inWarranty ? `Warranty till ${d.info.sold.warrantyUntil}` : "Sold by us — warranty over"}</Badge></div>}
              {pastItems.length > 0 && !d.imei && !d.brand && !d.model && (
                <div className="flex flex-col gap-1.5 rounded-[10px] bg-brand-soft p-2.5">
                  <span className="text-[13px] font-medium text-accent-2">Brought in before — tap to fill</span>
                  <div className="flex flex-wrap gap-1.5">{pastItems.map((p) => { const t = chipsFor(settings, p.deviceType).type; return <Choice key={p.id} on={false} onClick={() => fillFrom(d, p)}>{t.icon} {[p.brand, p.model].filter(Boolean).join(" ") || t.label}{p.imei && <span className="font-mono text-[12px] font-normal text-ink-soft">{p.imei}</span>}</Choice>; })}</div>
                </div>
              )}
              <ItemTypePicker types={types} value={d.deviceType} onChange={(key) => setType(d, key)} />
              <ItemFields type={L.type} v={d} set={(p) => set(d.key, p)} onId={(id) => void lookup({ ...d, imei: id })} suggestions={suggestions} catalog={catalog} part="main" refLabel={settings.refLabel} autoFocus={i === 0 && !many} />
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
                      <span>{[j.brand, j.model].filter(Boolean).join(" ")}{j.problems.length ? ` · ${j.problems.join(", ")}` : ""}{j.inWarranty ? " · under repair warranty" : ""}{j.claims ? <b className="text-accent-2"> · warranty claimed {j.claims.count > 1 ? `${j.claims.count} times, last on ` : "on "}{fmtDate(j.claims.last)}</b> : ""}</span>
                      {j.closed && (d.cameBackFromJobId === j.id
                        ? <Button type="button" variant="ghost" className="!h-7" onClick={() => set(d.key, { cameBackFromJobId: null, cameBackFromJobNo: "", keepLock: false })}>✓ Came back — undo</Button>
                        : <Button type="button" variant="secondary" className="!h-7" onClick={() => set(d.key, { cameBackFromJobId: j.id, cameBackFromJobNo: j.jobNo, keepLock: j.hasLock, deviceType: types.some((t) => t.key === j.deviceType) ? j.deviceType : d.deviceType, brand: d.brand || j.brand || "", model: d.model || j.model || "", colour: d.colour || j.colour || "", problems: d.problems.length ? d.problems : j.problems })}>Came back</Button>)}
                    </div>
                  ))}
                  {d.cameBackFromJobId && <span className="text-ink">Linked to {d.cameBackFromJobNo} — item, problems{d.keepLock ? " and lock" : ""} copied.</span>}
                </div>
              )}
              <SuggestTags label="What's wrong" options={L.problems} value={d.problems} onChange={(v) => set(d.key, { problems: v })} canLearn={canLearnChips} side={issuePrice(charges, d, sym)} />
              <Field label="Problem description"><Textarea rows={2} value={d.description} onChange={(e) => set(d.key, { description: e.target.value })} placeholder="What the customer says (optional)" /></Field>
              <Field label="Comment (staff only)"><Textarea rows={2} value={d.notes} onChange={(e) => set(d.key, { notes: e.target.value })} maxLength={2000} placeholder="Not shown to the customer" /></Field>
              <button type="button" aria-expanded={out} onClick={() => setMore((xs) => (out ? xs.filter((x) => x !== d.key) : [...xs, d.key]))} className="-mx-4 flex min-h-12 items-center gap-2 border-y border-line-soft px-4 text-left hover:bg-sel">
                <Icon name="plus" className={`h-4 w-4 shrink-0 text-accent transition-transform ${out ? "rotate-45" : ""}`} />
                <span className="shrink-0 text-[15px] font-semibold">Additional information</span>
                {n > 0 && <Badge tone="blue">{n} filled</Badge>}
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-soft">{n || out ? "" : [...(L.type.fields.length ? ["details"] : []), "handed in with", "risks", ...(L.type.lock ? ["lock"] : []), ...(L.conditions.length ? ["condition"] : []), "priority"].join(", ")}</span>
                <Icon name="chevron" className={`h-4 w-4 shrink-0 text-ink-soft transition-transform ${out ? "rotate-180" : ""}`} />
              </button>
              {out && <>
              <ItemFields type={L.type} v={d} set={(p) => set(d.key, p)} catalog={catalog} part="more" />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="w-full text-[13.5px] font-medium text-ink-soft sm:w-auto">Priority</span>
                {PRIORITIES.map((p) => <Choice key={p} on={d.priority === p} onClick={() => set(d.key, { priority: p })}>{PRIORITY_LABEL[p]}</Choice>)}
              </div>
              {d.priority === "express" && settings.priority.expressCharge > 0 && <p className="text-[12.5px] text-ink-soft">Express charge {fmt(settings.priority.expressCharge, sym)} — add it as a labour line on the job.</p>}
              <SuggestTags label="Handed in with" options={L.accessories} value={d.accessoriesIn} onChange={(v) => set(d.key, { accessoriesIn: v })} canLearn={canLearnChips} />
              <SuggestTags label="Not handed in (customer kept)" options={L.missing} value={d.missingItems} onChange={(v) => set(d.key, { missingItems: v })} canLearn={false} />
              <SuggestTags label="Customer accepts" options={L.risks} value={d.risks} onChange={(v) => set(d.key, { risks: v })} canLearn={canLearnChips} />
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
              </div>
              </>}
              <div className="flex flex-col gap-2">
                <span className="text-[13.5px] font-medium text-ink-soft">Photos <span className="font-normal">({d.photos.length}/10)</span></span>
                <div className="grid grid-cols-2 gap-3 sm:gap-x-4">
                  {([["Choose files", "From the gallery", "upload", false], ["Take photo", "Use the camera", "camera", true]] as const).map(([l, h, icon, cam]) => (
                    <label key={l} className="flex cursor-pointer items-center justify-center gap-2.5 rounded-[10px] border-[1.5px] border-dashed border-line p-3 focus-within:border-accent hover:border-accent hover:bg-sel">
                      {icon === "camera" ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} className="h-6 w-6 shrink-0 text-ink-soft" aria-hidden><path strokeLinecap="round" strokeLinejoin="round" d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" /><circle cx="12" cy="13" r="3.2" /></svg> : <Icon name={icon} className="h-6 w-6 shrink-0 text-ink-soft" />}
                      <span className="leading-tight"><span className="block text-[14px] font-medium">{l}</span><span className="block text-[12.5px] text-ink-soft">{h}</span></span>
                      <input type="file" accept="image/*" {...(cam ? { capture: "environment" as const } : { multiple: true })} className="sr-only" onClick={cam ? (e) => intercept(e, (f) => set(d.key, { photos: [...d.photos, f].slice(0, 10) })) : undefined} onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ""; set(d.key, { photos: [...d.photos, ...fs].slice(0, 10) }); }} />
                    </label>
                  ))}
                </div>
                {d.photos.length > 0 && <div className="flex flex-wrap gap-1.5">{d.photos.map((p, k) => (
                  <span key={k} className="flex h-8 items-center gap-1 rounded-md bg-zebra pl-2 text-[12.5px]">{p.name.slice(0, 18)}<button type="button" aria-label="Remove photo" className="h-8 w-8 text-stop" onClick={() => set(d.key, { photos: d.photos.filter((_, j) => j !== k) })}>✕</button></span>
                ))}</div>}
              </div>
              <Part icon="shield" title="Warranty and pricing">
              <div className="flex flex-col gap-2">
                <Checkbox label="Under warranty (customer's own — brand / shop warranty)" checked={d.intakeWarranty} onChange={(e) => set(d.key, { intakeWarranty: e.target.checked })} />
                {d.intakeWarranty && <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_180px]">
                  <Field label="Warranty details"><Input value={d.intakeWarrantyNote} onChange={(e) => set(d.key, { intakeWarrantyNote: e.target.value })} placeholder="Brand warranty, bill seen" maxLength={300} /></Field>
                  <Field label="Warranty till"><Input type="date" value={d.intakeWarrantyUntil} onChange={(e) => set(d.key, { intakeWarrantyUntil: e.target.value })} /></Field>
                </div>}
              </div>
              <JobChargesBox d={d} api={charges} set={(c) => set(d.key, { charges: c })} sym={sym} canEdit={canEditPrice} free={freeLabour(d)} />
              <div className="grid grid-cols-2 gap-3 sm:gap-x-4"><Field label={`Estimated cost (${sym})`} hint={charges.sum(d, freeLabour(d)) > 0 ? "Empty = the ticked charges" : "First estimate given to the customer"}><Input type="number" step="any" min="0" value={d.estimate} onChange={(e) => set(d.key, { estimate: e.target.value })} placeholder={String(charges.sum(d, freeLabour(d)))} /></Field></div>
              </Part>
              <Part icon="clock" title="Technician and date">
                {many && <div className="grid grid-cols-2 gap-1.5 sm:max-w-sm"><Choice on={!perItem} onClick={() => splitTech(false)}>Same for all items</Choice><Choice on={perItem} onClick={() => splitTech(true)}>Each item its own</Choice></div>}
                <div className="grid gap-3 sm:grid-cols-2 sm:gap-x-4">
                  <Field label="Assign to"><Select value={techOf(d)} onChange={(e) => (perItem ? set(d.key, { technicianId: e.target.value }) : setTechnicianId(e.target.value))} disabled={!canAssign}><option value="">Nobody yet</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
                  <Field label="Promised date and time" hint={!(perItem ? d.promisedAt : promisedAt) && d.priority !== "normal" ? "Empty = from the priority (Settings › Repair)" : undefined}><Input type="datetime-local" value={perItem ? d.promisedAt : promisedAt} onChange={(e) => (perItem ? set(d.key, { promisedAt: e.target.value }) : setPromisedAt(e.target.value))} /></Field>
                </div>
              </Part>
              {many && <div className="flex items-center justify-between">
                <Button type="button" variant="ghost" disabled={devices.length >= BATCH_MAX} onClick={() => add(copyOf(d))}>Copy this item</Button>
                <Button type="button" variant="ghost" className="!text-stop" onClick={() => remove(d.key)}>Remove</Button>
              </div>}
              {!many && nameOf(d) && <Button type="button" variant="ghost" className="self-start" onClick={() => add(copyOf(d))}>Copy this item</Button>}
              </>}
            </section>
          ); })}
          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" disabled={full} onClick={addNew} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[10px] border-[1.5px] border-dashed border-accent text-[14.5px] font-semibold text-accent hover:bg-brand-soft disabled:border-line disabled:text-ink-soft">{full ? `${BATCH_MAX} items is the most for one batch` : <><Icon name="plus" className="h-4 w-4" />Add another item</>}</button>
            <button type="button" disabled={room < 1} onClick={() => setImporting(true)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[10px] border-[1.5px] border-dashed border-accent text-[14.5px] font-semibold text-accent hover:bg-brand-soft disabled:border-line disabled:text-ink-soft"><Icon name="upload" className="h-4 w-4" />Import items from Excel</button>
          </div>
        </div>
      </EditorLayout>
    </form>
  );
}
