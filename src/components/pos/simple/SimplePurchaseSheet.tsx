"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterAddSupplier, counterHasUntrackedItems, counterPurchase, counterPurchaseItems, counterSuppliers, type CounterItem, type CounterSupplier } from "@/lib/services/counter-purchase";
import { counterBalance } from "@/lib/services/counter-money";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Avatar, Keypad, MethodButtons, PanelSheet } from "../PanelSheet";
import { useHoldRepeat } from "../useHoldRepeat";
import { PhoneInput } from "@/components/phone/PhoneInput";
import { CameraScan } from "@/components/shared/CameraScan";
import { useScannerInput } from "@/components/shared/useScannerInput";
import { QuickProductModal } from "@/components/products/QuickProductModal";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import { BillPicker, uploadBills } from "@/components/purchases/SupplierBills";
import type { ShrunkBill } from "@/components/purchases/shrinkBill";

/** `last`: the price paid last time (from this supplier, else the item's cost), to flag a price that went up. */
type Line = { variationId: number; name: string; unit: string | null; qty: string; price: string; last: string | null };
const num = (v: string) => { try { return v.trim() === "" || v === "." ? new Decimal(0) : new Decimal(v); } catch { return new Decimal(0); } };
const CREDIT = -1;
const UNTRACKED = "These items don't track stock — turn on Track stock in Products";
const LOAD_FAILED = "Could not load — check the internet and try again";

/**
 * Simple POS › More › Buy stock (docs/mockups/pos-more-and-screens.html §4): pick the supplier; tap what came — the
 * items bought from them before first, with the last price and what is in stock — and type quantity and price on a
 * keypad (the last price is filled in); then how it was paid, On credit being one of the ways. On a tablet the items
 * and the purchase list sit side by side. Posts a purchase received into stock at once (counter-purchase.ts).
 */
export function SimplePurchaseSheet({ sym, locationId, methods, accounts, categories = [], canPay = true, canAddSupplier = false, canAddProduct = false, canAttachBill = false, onClose }: {
  /** purchase.attach_bill: photos / PDF of the supplier's bill go up with the purchase */
  canAttachBill?: boolean;
  /** product.create: a scanned barcode no item has → "Add new product" (QuickProductModal) */
  canAddProduct?: boolean;
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** top-level categories, as chips over the items */
  categories?: Array<{ id: number; name: string }>;
  /** purchase.add_payment — without it the purchase is saved on credit only. */
  canPay?: boolean;
  /** "+ New supplier" — contact.supplier.create. */
  canAddSupplier?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const hold = useHoldRepeat(550, 380);
  const [supplier, setSupplier] = useState<CounterSupplier | null>(null);
  const [view, setView] = useState<"supplier" | "newSupplier" | "items" | "entry" | "pay">("supplier");
  const [q, setQ] = useState("");
  const [suppliers, setSuppliers] = useState<CounterSupplier[] | "failed" | null>(null);
  const [newSup, setNewSup] = useState({ name: "", mobile: "" });
  const [iq, setIq] = useState("");
  const [cat, setCat] = useState<number | null>(null);
  const [items, setItems] = useState<{ key: string; rows: CounterItem[]; /** empty because the matching items don't track stock */ untracked?: boolean; failed?: boolean } | null>(null);
  const [tries, setTries] = useState(0); // Try again: loads the list on screen once more
  const [lines, setLines] = useState<Line[]>([]);
  // the item being added / edited: index into lines (-1 = new), and which box the keypad types into
  const [entry, setEntry] = useState<{ index: number; line: Line; field: "qty" | "price"; fresh: boolean } | null>(null);
  const [billNo, setBillNo] = useState("");
  const [bills, setBills] = useState<ShrunkBill[]>([]);
  const [done, setDone] = useState<{ docNo: string; total: string; items: number; paid: string | null; name: string } | null>(null);
  const [pending, start] = useTransition();
  const [balOf, setBalOf] = useState<{ id: number; v: string } | null>(null);
  const supplierId = supplier?.id ?? null;
  const bal = balOf && supplier && balOf.id === supplier.id ? new Decimal(balOf.v) : null;

  useEffect(() => {
    if (view !== "supplier") return;
    let live = true;
    const h = setTimeout(() => { counterSuppliers(q).then((r) => { if (live) setSuppliers(r); }).catch(() => { if (live) setSuppliers("failed"); }); }, q ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [q, view, tries]);

  const itemsKey = `${supplierId}|${cat}|${iq}`;
  useEffect(() => {
    if (view !== "items" || !supplierId) return;
    let live = true;
    const h = setTimeout(() => {
      const categoryId = iq.trim() ? null : cat;
      counterPurchaseItems(iq, supplierId, { locationId, categoryId })
        .then(async (rows) => {
          const untracked = rows.length === 0 && live ? await counterHasUntrackedItems(iq, categoryId) : false;
          if (live) setItems({ key: itemsKey, rows, untracked });
        }).catch(() => { if (live) setItems({ key: itemsKey, rows: [], failed: true }); });
    }, iq ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [iq, view, supplierId, cat, locationId, itemsKey, tries]);
  const shown = items?.key === itemsKey ? items : null;
  const rows = shown?.rows ?? null;

  useEffect(() => {
    if (!supplier) return;
    let live = true;
    counterBalance(supplier.id, "out").then((b) => { if (live && b) setBalOf({ id: supplier.id, v: b.balance }); }).catch(() => {});
    return () => { live = false; };
  }, [supplier]);

  const visible = useMemo(() => (canPay ? methods.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)) : []), [methods, accounts, canPay]);
  const ordered = useMemo(() => {
    const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
    return [...visible].sort((a, b) => rank(a) - rank(b));
  }, [visible]);
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const pickMethod = (id: number) => { setMethodId(id); setSplit(null); };
  const [methodId, setMethodId] = useState<number>(ordered[0]?.id ?? CREDIT);
  const credit = methodId === CREDIT;
  const method = visible.find((m) => m.id === methodId) ?? null;
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? null;

  const lineTotal = (l: Line) => num(l.qty).mul(num(l.price));
  const total = lines.reduce((a, l) => a.plus(lineTotal(l)), new Decimal(0));
  const title = t("Buy stock");
  const steps = [t("Supplier"), t("Items"), t("Pay")];

  // a new supplier's bill starts at their usual items (what was bought from them before is listed first)
  const pickSupplier = (sp: CounterSupplier) => { setSupplier(sp); setView(lines.length ? "pay" : "items"); setQ(""); };
  const startNewSupplier = () => {
    const typed = q.trim();
    setNewSup(/^[+\d\s-]{6,}$/.test(typed) ? { name: "", mobile: typed.replace(/[\s-]/g, "") } : { name: typed, mobile: "" });
    setView("newSupplier");
  };
  const addSupplier = () => {
    const name = newSup.name.trim(), mobile = newSup.mobile.trim();
    if (!name) return toast(t("Enter the name"), "error");
    if (!mobile) return toast(t("Enter a valid phone number"), "error");
    start(async () => {
      const r = await counterAddSupplier({ name, mobile });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add"), "error");
      pickSupplier({ id: r.data.id, name, sub: mobile, due: "0.00" });
    });
  };

  const openItem = (it: CounterItem) => {
    if (it.blocked) return toast(t(it.blocked), "error");
    const at = lines.findIndex((l) => l.variationId === it.variationId);
    const last = Number(it.price) > 0 ? new Decimal(it.price).toString() : null;
    if (at >= 0) setEntry({ index: at, line: lines[at]!, field: "qty", fresh: true });
    else setEntry({ index: -1, line: { variationId: it.variationId, name: it.name, unit: it.unit, qty: "", price: last ?? "", last }, field: "qty", fresh: true });
    setView("entry");
  };
  const editLine = (i: number) => { setEntry({ index: i, line: lines[i]!, field: "qty", fresh: true }); setView("entry"); };
  const saveEntry = () => {
    if (!entry) return;
    if (num(entry.line.qty).lte(0)) return toast(t("Enter the quantity"), "error");
    if (entry.line.price.trim() === "") { setEntry({ ...entry, field: "price", fresh: true }); return toast(t("Enter the price"), "error"); }
    setLines((ls) => (entry.index >= 0 ? ls.map((l, i) => (i === entry.index ? entry.line : l)) : [...ls, entry.line]));
    setEntry(null); setIq(""); setView("items");
  };
  // the keypad types into the picked box; the first key on a box that was just opened replaces what is in it
  const press = (k: string) => setEntry((e) => {
    if (!e) return e;
    const cur = e.fresh ? "" : e.line[e.field];
    let v = k === "⌫" ? (e.fresh ? "" : cur.slice(0, -1)) : k === "." ? (cur.includes(".") ? cur : (cur || "0") + ".") : (cur === "0" ? k : cur + k);
    v = v.slice(0, 12);
    return { ...e, fresh: false, line: { ...e.line, [e.field]: v } };
  });

  // A scan (scanner's Enter or the camera) adds the item at once: one more of it if it is already on the list, else 1
  // at the last price paid. Only an item with no price yet opens the quantity / price screen. A barcode no item has
  // offers a new product from it when the user may add products.
  const [newCode, setNewCode] = useState<string | null>(null);
  const looksLikeBarcode = (v: string) => /^\d{8,14}$/.test(v.trim());
  const addScanned = async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    let found: CounterItem[], untracked = false;
    try {
      found = await counterPurchaseItems(code, supplierId, { locationId });
      if (!found.length) untracked = await counterHasUntrackedItems(code);
    } catch { return toast(t(LOAD_FAILED), "error"); } // not "no such item": that would offer to add it again
    if (found.length > 1) { setIq(code); setView("items"); return; } // the code matched several: pick one
    const it = found[0];
    if (!it) {
      if (untracked) return toast(t(UNTRACKED), "error");
      if (canAddProduct && looksLikeBarcode(code)) return setNewCode(code);
      return toast(t("Nothing found"), "error");
    }
    if (it.blocked) return toast(t(it.blocked), "error");
    // scans can overlap (each waits for the server): count on the latest lines, not the ones this scan started with
    const onList = lines.some((l) => l.variationId === it.variationId);
    if (!onList && !(Number(it.price) > 0)) return openItem(it);
    setLines((ls) => {
      const at = ls.findIndex((l) => l.variationId === it.variationId);
      if (at < 0) return [...ls, { variationId: it.variationId, name: it.name, unit: it.unit, qty: "1", price: new Decimal(it.price).toString(), last: new Decimal(it.price).toString() }];
      return ls.map((l, i) => (i === at ? { ...l, qty: num(l.qty).plus(1).toString() } : l));
    });
    toast(onList ? t("One more {name}", { name: it.name }) : t("Added {name}", { name: it.name }));
    setIq(""); setView("items");
  };
  useScannerInput((code) => void addScanned(code), { enabled: (view === "items" || view === "pay") && !newCode && !pending });
  const fromNewProduct = (v: PickedVariation) => {
    setNewCode(null);
    // the price box is what was paid per unit, with tax (as counterPurchaseItems shows it)
    const paid = new Decimal(v.purchasePriceExc ?? 0).mul(new Decimal(1).plus(new Decimal(v.taxRate ?? 0).div(100))).toDecimalPlaces(2);
    setItems(null);
    setEntry({ index: -1, line: { variationId: v.variationId, name: v.name + (v.variation && v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), unit: v.unit ?? null, qty: "", price: paid.gt(0) ? paid.toString() : "", last: null }, field: "qty", fresh: true });
    setView("entry");
  };
  const removeLine = (variationId: number) => { setLines((ls) => ls.filter((l) => l.variationId !== variationId)); return false; };

  const save = () => {
    if (!supplier) return setView("supplier");
    if (!lines.length) return toast(t("Add at least one item"), "error");
    if (!credit && !method) return toast(t("Pick how"), "error");
    const wrong = splitProblem(split, total, sym, { t });
    if (wrong) return toast(wrong, "error");
    start(async () => {
      const r = await counterPurchase({
        contactId: supplier.id, locationId, referenceNo: billNo.trim() || null,
        lines: lines.map((l) => ({ variationId: l.variationId, quantity: l.qty, price: l.price || "0" })),
        split: credit ? null : split, paymentMethodId: credit ? null : method!.id, accountId: credit ? null : accountFor(method!),
      });
      if (!r.ok) return toast(r.error.message, "error");
      if (bills.length) {
        const up = await uploadBills(r.data.id, bills);
        if (up.failed) toast(t("Purchase saved, but the bill did not upload: {why}. Add it on the purchase page.", { why: up.error ?? "" }), "error");
      }
      setDone({ docNo: r.data.docNo, total: r.data.total, items: r.data.items, paid: credit ? null : split ? split.map((l) => t(ordered.find((m) => m.id === l.paymentMethodId)?.name ?? "")).join(" + ") : t(method!.name), name: supplier.name });
      router.refresh();
    });
  };
  const again = () => { setSplit(null); setDone(null); setSupplier(null); setLines([]); setBillNo(""); setBills([]); setView("supplier"); };
  const big = "h-14 w-full rounded-[12px] text-[18px] font-bold active:scale-[.99] disabled:active:scale-100";
  const modal = newCode && <QuickProductModal code={newCode} onClose={() => setNewCode(null)} onCreated={fromNewProduct} />;

  if (done) {
    return (
      <PanelSheet title={title} onClose={onClose} footer={
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className={`${big} border-2 border-line bg-white text-brand`}>{t("Buy more")}</button>
          <button type="button" onClick={onClose} className={`${big} bg-accent text-white`}>{t("Done")}</button>
        </div>
      }>
        <div className="my-auto py-6 text-center">
          <div className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-full bg-accent text-[32px] text-white">✓</div>
          <div className="text-[22px] font-bold">{t("Bought {amount}", { amount: fmt(done.total, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{t("from {name}", { name: done.name })} · {done.docNo}</div>
          <div className="mt-2 text-[16px]">{t("{n} items added to stock", { n: done.items })}</div>
          <div className="mt-1 text-[16px] font-semibold">{done.paid ? t("Paid by {method}", { method: done.paid }) : t("On credit — added to what you owe them")}</div>
        </div>
      </PanelSheet>
    );
  }

  if (view === "newSupplier") {
    return (
      <PanelSheet title={t("New supplier")} onClose={onClose} onBack={() => setView("supplier")}
        footer={<button type="button" disabled={pending} onClick={addSupplier} className={`${big} bg-accent text-white disabled:opacity-40`}>{pending ? t("Saving…") : t("Add and continue")}</button>}>
        <p className="text-[15px] text-ink-soft">{t("New supplier — name and phone are enough.")}</p>
        <input autoFocus value={newSup.name} onChange={(e) => setNewSup((v) => ({ ...v, name: e.target.value }))} placeholder={t("Name")} className="h-14 w-full rounded-[12px] border border-line px-4 text-[18px] outline-none focus:border-accent" />
        <PhoneInput defaultValue={newSup.mobile} onPhoneChange={(m) => setNewSup((v) => ({ ...v, mobile: m }))} placeholder={t("Phone number")} className="!h-14 !rounded-r-[12px] !text-[18px]" />
      </PanelSheet>
    );
  }

  const loadFailed = (retry: () => void) => (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
      <span className="text-[16px] text-ink-soft">{t(LOAD_FAILED)}</span>
      <button type="button" onClick={retry} className="h-12 rounded-[10px] border-2 border-accent bg-white px-6 text-[16px] font-semibold text-accent active:bg-brand-soft">{t("Try again")}</button>
    </div>
  );

  if (view === "supplier" || !supplier) {
    return (
      <PanelSheet title={title} steps={steps} step={0} onClose={onClose} onBack={supplier ? () => setView(lines.length ? "pay" : "items") : undefined}>
        <div className="text-[15px] font-semibold text-ink-soft">{t("Who did you buy from?")}</div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder={t("Name or phone")} className="h-11 w-full rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent" />
        {canAddSupplier && <button type="button" onClick={startNewSupplier} className="self-start text-[15px] font-semibold text-accent">+ {t("New supplier")}</button>}
        <div className="overflow-hidden rounded-[14px] border border-line">
          {suppliers === null && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {suppliers === "failed" && loadFailed(() => { setSuppliers(null); setTries((n) => n + 1); })}
          {suppliers !== "failed" && suppliers?.length === 0 && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
          {suppliers !== "failed" && suppliers?.map((sp) => (
            <button key={sp.id} type="button" onClick={() => pickSupplier(sp)} className="flex min-h-[62px] w-full items-center gap-3 border-b border-line-soft bg-white px-3.5 text-left last:border-b-0 active:bg-brand-soft">
              <Avatar name={sp.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16.5px] font-semibold">{sp.name}</span>
                {sp.sub && <span className="block truncate text-[13.5px] text-ink-soft">{sp.sub}</span>}
              </span>
              {Math.abs(Number(sp.due)) > 0.005 && (
                <span className="shrink-0 text-right">
                  <span className="block text-[17px] font-bold tabular-nums">{fmt(Math.abs(Number(sp.due)).toFixed(2), sym)}</span>
                  <span className="block text-[12px] text-ink-soft">{Number(sp.due) < 0 ? t("Paid ahead") : t("you owe")}</span>
                </span>
              )}
            </button>
          ))}
        </div>
      </PanelSheet>
    );
  }

  if (view === "entry" && entry) {
    const l = entry.line;
    const up = l.last && num(l.price).gt(num(l.last)) ? l.last : null;
    const box = (field: "qty" | "price", label: string, value: string) => (
      <button type="button" onClick={() => setEntry({ ...entry, field, fresh: true })} aria-pressed={entry.field === field}
        className={`flex min-h-[72px] flex-col justify-center rounded-[12px] px-4 text-left ${entry.field === field ? "border-2 border-accent bg-brand-soft" : "border border-line bg-white"}`}>
        <span className="text-[13px] font-semibold text-ink-soft">{label}</span>
        <span className="text-[28px] font-bold tabular-nums leading-tight">{value || "0"}</span>
      </button>
    );
    return (
      <PanelSheet title={l.name} onClose={onClose} onBack={() => { setEntry(null); setView("items"); }}
        footer={<button type="button" onClick={saveEntry} disabled={num(l.qty).lte(0)} className={`${big} bg-accent text-white disabled:bg-[#c9d6ec]`}>
          {entry.index >= 0 ? t("Update · {amount}", { amount: fmt(lineTotal(l).toFixed(2), sym) }) : t("Add · {amount}", { amount: fmt(lineTotal(l).toFixed(2), sym) })}
        </button>}>
        <div className="mx-auto grid w-full max-w-[460px] gap-3">
          <div className="grid grid-cols-2 gap-2">
            {box("qty", `${t("Quantity")}${l.unit ? ` (${l.unit})` : ""}`, l.qty)}
            {box("price", t("Price per {unit}", { unit: l.unit ?? t("item") }), l.price)}
          </div>
          <div className="min-h-[20px] px-1 text-[14px]">
            {up ? <span className="font-semibold text-stop">{t("Price up — last time {price}", { price: fmt(up, sym) })}</span>
              : l.last ? <span className="text-ink-soft">{t("Last time {price}", { price: fmt(l.last, sym) })}</span> : null}
          </div>
          <Keypad onKey={press} dot />
        </div>
        {modal}
      </PanelSheet>
    );
  }

  const list = (compact: boolean) => (
    <div className="overflow-hidden rounded-[14px] border border-line">
      {lines.length === 0 && <div className="px-4 py-8 text-center text-[15px] text-ink-soft">{t("Tap an item or scan its barcode")}</div>}
      {lines.map((l, i) => (
        <button key={l.variationId} type="button" onClick={() => editLine(i)} {...hold(() => removeLine(l.variationId))}
          className={`flex w-full select-none items-center gap-2 border-b border-line-soft bg-white px-3.5 text-left last:border-b-0 active:bg-brand-soft [-webkit-touch-callout:none] ${compact ? "min-h-[52px]" : "min-h-[58px]"}`}>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15.5px] font-semibold">{l.name}</span>
            <span className="block text-[13.5px] tabular-nums text-ink-soft">
              {l.qty}{l.unit ? ` ${l.unit}` : ""} × {fmt(num(l.price).toFixed(2), sym)}
              {l.last && num(l.price).gt(num(l.last)) && <span className="ml-1.5 font-semibold text-stop">↑ {t("price up")}</span>}
            </span>
          </span>
          <span className="shrink-0 text-[16px] font-bold tabular-nums">{fmt(lineTotal(l).toFixed(2), sym)}</span>
        </button>
      ))}
      {lines.length > 0 && <div className="bg-zebra/60 px-3.5 py-1.5 text-[12.5px] text-ink-soft">{t("Tap to change · hold to take it off")}</div>}
    </div>
  );

  const supplierRow = (
    <button type="button" onClick={() => setView("supplier")} className="flex w-full items-center gap-3 rounded-[14px] border border-line px-3.5 py-2 text-left active:bg-zebra">
      <Avatar name={supplier.name} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] font-semibold">{supplier.name}</span>
        <span className="block text-[13px] text-accent">{t("Change")}</span>
      </span>
      {bal && Math.abs(bal.toNumber()) > 0.005 && (
        <span className="shrink-0 text-right">
          <span className="block text-[16px] font-bold tabular-nums">{fmt(bal.abs().toFixed(2), sym)}</span>
          <span className="block text-[12px] text-ink-soft">{bal.lt(-0.005) ? t("Paid ahead") : t("you owe")}</span>
        </span>
      )}
    </button>
  );

  if (view === "pay") {
    return (
      <PanelSheet title={title} steps={steps} step={2} onClose={onClose} onBack={() => setView("items")} footer={
        <button type="button" disabled={pending || !lines.length || (!credit && !method)} onClick={save} className={`${big} bg-accent text-white disabled:bg-[#c9d6ec]`}>
          {pending ? t("Saving…") : credit ? t("Save · {amount} on credit", { amount: fmt(total.toFixed(2), sym) }) : t("Pay {amount}", { amount: fmt(total.toFixed(2), sym) })}
        </button>
      }>
        {supplierRow}
        {list(true)}
        <div className="flex items-center justify-between rounded-[12px] bg-zebra px-4 py-3">
          <span className="text-[16px] font-semibold text-ink-soft">{t("Total")} · {t("{n} items", { n: lines.length })}</span>
          <span className="text-[30px] font-bold tabular-nums leading-none">{fmt(total.toFixed(2), sym)}</span>
        </div>
        <input value={billNo} onChange={(e) => setBillNo(e.target.value.slice(0, 60))} placeholder={t("Supplier's bill no. (optional)")} className="h-11 w-full rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent" />
        {canAttachBill && <BillPicker value={bills} onChange={setBills} large />}
        <div>
          <div className="mb-1.5 text-[14px] font-semibold text-ink-soft">{t("How")}</div>
          <MethodButtons methods={ordered} value={split ? null : methodId} onChange={pickMethod} extra={
            <button type="button" onClick={() => pickMethod(CREDIT)} aria-pressed={credit}
              className={`h-12 truncate rounded-[10px] px-2 text-[16px] font-semibold ${credit ? "border-2 border-brand bg-brand-soft text-brand" : "border border-line bg-white text-ink"}`}>
              {t("On credit")}
            </button>
          } />
          {!credit && total.gt(0) && <div className="mt-2"><MultiPayField simple split={split} onSplit={(l) => setSplit(l)} total={total.toFixed(2)} sym={sym} methods={ordered} accounts={accounts} paying /></div>}
          {credit && <p className="mt-1.5 px-1 text-[13px] text-ink-soft">{t("Not paid now — added to what you owe them")}</p>}
        </div>
      </PanelSheet>
    );
  }

  // items: what came in, side by side with the purchase list on a tablet
  const before = rows?.filter((r) => r.fromSupplier) ?? [];
  const others = rows?.filter((r) => !r.fromSupplier) ?? [];
  const tile = (it: CounterItem) => {
    const on = lines.find((l) => l.variationId === it.variationId);
    return (
      <button key={it.variationId} type="button" onClick={() => openItem(it)}
        className={`relative flex min-h-[78px] flex-col justify-center rounded-[10px] px-2.5 py-2 text-left active:bg-brand-soft ${on ? "border-2 border-accent bg-brand-soft" : "border border-line bg-white"} ${it.blocked ? "opacity-50" : ""}`}>
        <span className="line-clamp-2 break-words text-[15px] font-semibold leading-tight">{it.name}</span>
        <span className="mt-1 flex items-baseline justify-between gap-1 text-[12.5px] text-ink-soft">
          <span className="truncate">{Number(it.price) > 0 ? `${fmt(it.price, sym)}${it.unit ? `/${it.unit}` : ""}` : t("no price yet")}</span>
          {it.stock != null && <span className={`shrink-0 tabular-nums ${Number(it.stock) <= 0 ? "font-semibold text-stop" : ""}`}>{t("{n} in stock", { n: new Decimal(it.stock).toDecimalPlaces(2).toString() })}</span>}
        </span>
        {on && <span className="absolute -right-1.5 -top-1.5 grid h-6 min-w-6 place-items-center rounded-full bg-accent px-1.5 text-[12px] font-bold text-white">{on.qty}</span>}
      </button>
    );
  };
  const grid = "grid grid-cols-3 gap-2 max-sm:grid-cols-2";
  const chip = (active: boolean) => `h-9 shrink-0 rounded-full px-3.5 text-[14px] font-semibold whitespace-nowrap ${active ? "bg-brand text-white" : "border border-line bg-white"}`;
  return (
    <PanelSheet title={title} steps={steps} step={1} onClose={onClose} onBack={() => setView("supplier")} wide footer={
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] text-ink-soft">{t("{n} items", { n: lines.length })}</span>
          <span className="block text-[22px] font-bold tabular-nums leading-tight">{fmt(total.toFixed(2), sym)}</span>
        </span>
        <button type="button" disabled={!lines.length} onClick={() => setView("pay")} className="h-14 shrink-0 rounded-[12px] bg-accent px-8 text-[18px] font-bold text-white disabled:bg-[#c9d6ec]">{t("Next: Pay")}</button>
      </div>
    }>
      <div className="grid min-h-0 gap-4 sm:grid-cols-[1.35fr_1fr]">
        <div className="flex min-w-0 flex-col gap-3">
          {supplierRow}
          <div className="flex items-center gap-2">
            <input value={iq} onChange={(e) => setIq(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addScanned(iq); } }} type="search" placeholder={t("Search or scan")} className="h-11 min-w-0 flex-1 rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent" />
            <CameraScan label="" title={t("Scan a barcode with the camera")} onScan={(code) => void addScanned(code)} className="!h-11 !w-11 shrink-0 !rounded-[10px]" />
          </div>
          {categories.length > 0 && !iq.trim() && (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
              <button type="button" onClick={() => setCat(null)} className={chip(cat == null)}>{t("All")}</button>
              {categories.map((c) => <button key={c.id} type="button" onClick={() => setCat(c.id)} className={chip(cat === c.id)}>{c.name}</button>)}
            </div>
          )}
          {canAddProduct && rows?.length === 0 && !shown?.failed && !shown?.untracked && looksLikeBarcode(iq) && (
            <button type="button" onClick={() => setNewCode(iq.trim())} className="h-12 w-full rounded-[10px] border border-dashed border-brand/50 text-[15px] font-semibold text-accent">{t("+ New product with barcode {code}", { code: iq.trim() })}</button>
          )}
          {rows === null && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {shown?.failed && loadFailed(() => { setItems(null); setTries((n) => n + 1); })}
          {rows?.length === 0 && !shown?.failed && <div className="px-4 py-8 text-center text-[16px] text-ink-soft">{shown?.untracked ? t(UNTRACKED) : t("Nothing found")}</div>}
          {before.length > 0 && (
            <>
              <div className="-mb-1 text-[13px] font-semibold uppercase tracking-wide text-ink-soft">{t("Bought from {name} before", { name: supplier.name })}</div>
              <div className={grid}>{before.map(tile)}</div>
            </>
          )}
          {others.length > 0 && (
            <>
              {before.length > 0 && <div className="-mb-1 text-[13px] font-semibold uppercase tracking-wide text-ink-soft">{t("All items")}</div>}
              <div className={grid}>{others.map(tile)}</div>
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2 self-start sm:sticky sm:top-0 max-sm:hidden">
          <div className="text-[13px] font-semibold uppercase tracking-wide text-ink-soft">{t("This purchase")}</div>
          {list(false)}
        </div>
      </div>
      {modal}
    </PanelSheet>
  );
}
