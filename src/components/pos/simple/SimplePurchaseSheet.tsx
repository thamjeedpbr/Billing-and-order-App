"use client";
import { Fragment, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterAddSupplier, counterPurchase, counterPurchaseItems, counterSuppliers, type CounterItem, type CounterSupplier } from "@/lib/services/counter-purchase";
import { counterBalance } from "@/lib/services/counter-money";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Sheet } from "../Sheet";
import { PhoneInput } from "@/components/phone/PhoneInput";
import { CameraScan } from "@/components/shared/CameraScan";
import { useScannerInput } from "@/components/shared/useScannerInput";
import { QuickProductModal } from "@/components/products/QuickProductModal";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import { BillPicker, uploadBills } from "@/components/purchases/SupplierBills";
import type { ShrunkBill } from "@/components/purchases/shrinkBill";

const ICON: Record<string, string> = { cash: "💵", upi: "📱", card: "💳", bank: "🏦", bank_transfer: "🏦", cheque: "📝" };
type Line = { variationId: number; name: string; unit: string | null; qty: string; price: string };
const num = (v: string) => { try { return v.trim() === "" ? new Decimal(0) : new Decimal(v); } catch { return new Decimal(0); } };
const clean = (v: string) => v.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 12);

/**
 * Simple POS › More › Buy stock: pick the supplier, add what came (quantity × price paid), pick how it was paid — or
 * Credit — and save. Posts a purchase received into stock at once (counter-purchase.ts), paid out of the drawer.
 */
export function SimplePurchaseSheet({ sym, locationId, methods, accounts, canPay = true, canAddSupplier = false, canAddProduct = false, canAttachBill = false, onClose }: {
  /** purchase.attach_bill: photos / PDF of the supplier's bill go up with the purchase */
  canAttachBill?: boolean;
  /** product.create: a scanned barcode no item has → "Add new product" (QuickProductModal) */
  canAddProduct?: boolean;
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** purchase.add_payment — without it the purchase is saved on credit only. */
  canPay?: boolean;
  /** "+ New supplier" — contact.supplier.create. */
  canAddSupplier?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [supplier, setSupplier] = useState<CounterSupplier | null>(null);
  const [view, setView] = useState<"supplier" | "newSupplier" | "bill" | "items" | "entry">("supplier");
  const [q, setQ] = useState("");
  const [suppliers, setSuppliers] = useState<CounterSupplier[] | null>(null);
  const [newSup, setNewSup] = useState({ name: "", mobile: "" });
  const [iq, setIq] = useState("");
  const [items, setItems] = useState<CounterItem[] | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  // the item being added / edited: index into lines, or -1 for a new one
  const [entry, setEntry] = useState<{ index: number; line: Line } | null>(null);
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
    const h = setTimeout(() => { counterSuppliers(q).then((r) => { if (live) setSuppliers(r); }).catch(() => { if (live) setSuppliers([]); }); }, q ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [q, view]);

  useEffect(() => {
    if (view !== "items") return;
    let live = true;
    const h = setTimeout(() => { counterPurchaseItems(iq, supplierId).then((r) => { if (live) setItems(r); }).catch(() => { if (live) setItems([]); }); }, iq ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [iq, view, supplierId]);

  useEffect(() => {
    if (!supplier) return;
    let live = true;
    counterBalance(supplier.id, "out").then((b) => { if (live && b) setBalOf({ id: supplier.id, v: b.balance }); }).catch(() => {});
    return () => { live = false; };
  }, [supplier]);

  const visible = useMemo(() => (canPay ? methods.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)) : []), [methods, accounts, canPay]);
  const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
  const ordered = [...visible].sort((a, b) => rank(a) - rank(b));
  const [methodId, setMethodId] = useState<number | null>(ordered[0]?.id ?? null);
  const method = visible.find((m) => m.id === methodId) ?? null;
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? null;

  const lineTotal = (l: Line) => num(l.qty).mul(num(l.price));
  const total = lines.reduce((a, l) => a.plus(lineTotal(l)), new Decimal(0));
  const title = t("Buy stock");

  // a new supplier's bill starts at their usual items (what was bought from them before is listed first)
  const pickSupplier = (s: CounterSupplier) => { if (s.id !== supplier?.id) setItems(null); setSupplier(s); setView(lines.length ? "bill" : "items"); setQ(""); };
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
    if (at >= 0) setEntry({ index: at, line: lines[at]! });
    else setEntry({ index: -1, line: { variationId: it.variationId, name: it.name, unit: it.unit, qty: "", price: Number(it.price) > 0 ? new Decimal(it.price).toString() : "" } });
    setView("entry");
  };
  const saveEntry = () => {
    if (!entry) return;
    if (num(entry.line.qty).lte(0)) return toast(t("Enter the quantity"), "error");
    if (entry.line.price.trim() === "") return toast(t("Enter the price"), "error");
    setLines((ls) => (entry.index >= 0 ? ls.map((l, i) => (i === entry.index ? entry.line : l)) : [...ls, entry.line]));
    setEntry(null); setIq(""); setView("bill");
  };
  // A scan (scanner's Enter or the camera): the one item with that code opens at once; a barcode no item has offers a
  // new product from it (looked up in the free product lists) when the user may add products.
  const [newCode, setNewCode] = useState<string | null>(null);
  const looksLikeBarcode = (v: string) => /^\d{8,14}$/.test(v.trim());
  const resolveScan = async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    setIq(code);
    const found = await counterPurchaseItems(code, supplierId).catch(() => [] as CounterItem[]);
    if (found.length === 1) return openItem(found[0]!);
    if (!found.length && canAddProduct && looksLikeBarcode(code)) return setNewCode(code);
    if (!found.length) toast(t("Nothing found"), "error");
  };
  /**
   * A scanner or camera scan on the bill or the item list adds the item at once, nothing tapped: one more of it if it is
   * already on the bill, else 1 at the last price paid. Only an item with no price yet opens the quantity / price screen.
   */
  const addScanned = async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    const found = await counterPurchaseItems(code, supplierId).catch(() => [] as CounterItem[]);
    if (found.length > 1) { setIq(code); setItems(found); setView("items"); return; } // the code matched several: pick one
    const it = found[0];
    if (!it) {
      if (canAddProduct && looksLikeBarcode(code)) return setNewCode(code);
      return toast(t("Nothing found"), "error");
    }
    if (it.blocked) return toast(t(it.blocked), "error");
    // scans can overlap (each waits for the server): count on the latest lines, not the ones this scan started with
    const onBill = lines.some((l) => l.variationId === it.variationId);
    if (!onBill && !(Number(it.price) > 0)) return openItem(it);
    setLines((ls) => {
      const at = ls.findIndex((l) => l.variationId === it.variationId);
      if (at < 0) return [...ls, { variationId: it.variationId, name: it.name, unit: it.unit, qty: "1", price: Number(it.price) > 0 ? new Decimal(it.price).toString() : "" }];
      return ls.map((l, i) => (i === at ? { ...l, qty: num(l.qty).plus(1).toString() } : l));
    });
    toast(onBill ? t("One more {name}", { name: it.name }) : t("Added {name}", { name: it.name }));
    setIq(""); setView("bill");
  };
  useScannerInput((code) => void addScanned(code), { enabled: (view === "bill" || view === "items") && !newCode && !pending });
  const fromNewProduct = (v: PickedVariation) => {
    setNewCode(null);
    // the price box is what was paid per unit, with tax (as counterPurchaseItems shows it)
    const paid = new Decimal(v.purchasePriceExc ?? 0).mul(new Decimal(1).plus(new Decimal(v.taxRate ?? 0).div(100))).toDecimalPlaces(2);
    setItems(null);
    setEntry({ index: -1, line: { variationId: v.variationId, name: v.name + (v.variation && v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), unit: v.unit ?? null, qty: "", price: paid.gt(0) ? paid.toString() : "" } });
    setView("entry");
  };
  const removeLine = (i: number) => setLines((ls) => ls.filter((_, j) => j !== i));

  /** Pay now (with the picked method) or On credit (not paid — added to what you owe them). */
  const save = (credit: boolean) => {
    if (!supplier) return setView("supplier");
    if (!lines.length) return toast(t("Add at least one item"), "error");
    if (!credit && !method) return toast(t("Pick how"), "error");
    start(async () => {
      const r = await counterPurchase({
        contactId: supplier.id, locationId, referenceNo: billNo.trim() || null,
        lines: lines.map((l) => ({ variationId: l.variationId, quantity: l.qty, price: l.price || "0" })),
        paymentMethodId: credit ? null : method!.id, accountId: credit ? null : accountFor(method!),
      });
      if (!r.ok) return toast(r.error.message, "error");
      if (bills.length) {
        const up = await uploadBills(r.data.id, bills);
        if (up.failed) toast(t("Purchase saved, but the bill did not upload: {why}. Add it on the purchase page.", { why: up.error ?? "" }), "error");
      }
      setDone({ docNo: r.data.docNo, total: r.data.total, items: r.data.items, paid: credit ? null : t(method!.name), name: supplier.name });
      router.refresh();
    });
  };
  const again = () => { setDone(null); setSupplier(null); setLines([]); setBillNo(""); setBills([]); setView("supplier"); };

  if (done) {
    return (
      <Sheet title={title} onClose={onClose} width="w-[520px]" zIndex="z-[160]">
        <div className="py-4 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent text-[34px] text-white">✓</div>
          <div className="text-[22px] font-bold">{t("Bought {amount}", { amount: fmt(done.total, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{t("from {name}", { name: done.name })} · {done.docNo}</div>
          <div className="mt-2 text-[16px]">{t("{n} items added to stock", { n: done.items })}</div>
          <div className="mt-1 text-[16px] font-semibold">{done.paid ? t("Paid by {method}", { method: done.paid }) : t("On credit — added to what you owe them")}</div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className="h-14 rounded-2xl bg-white text-[17px] font-semibold ring-1 ring-line active:bg-zebra">{t("Buy more")}</button>
          <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-brand text-[17px] font-bold text-white active:scale-[.98]">{t("Done")}</button>
        </div>
      </Sheet>
    );
  }

  const supplierChip = supplier && (
    <button type="button" onClick={() => setView("supplier")} className="mb-3 flex w-full items-center justify-between rounded-2xl bg-white px-4 py-3 text-left ring-1 ring-line active:bg-zebra">
      <span className="min-w-0">
        <span className="block truncate text-[17px] font-semibold">{supplier.name}</span>
        <span className="block text-[14px] text-brand">{t("Change")}</span>
      </span>
      {bal && (
        <span className="shrink-0 text-right">
          <span className="block text-[13px] text-ink-soft">{bal.lt(-0.005) ? t("Paid ahead") : t("You owe")}</span>
          <span className="block text-[20px] font-bold tabular-nums">{fmt(bal.abs().toFixed(2), sym)}</span>
        </span>
      )}
    </button>
  );

  let body: React.ReactNode;
  if (view === "newSupplier") {
    body = (
      <>
        <p className="mb-3 text-[15px] text-ink-soft">{t("New supplier — name and phone are enough.")}</p>
        <input autoFocus value={newSup.name} onChange={(e) => setNewSup((v) => ({ ...v, name: e.target.value }))} placeholder={t("Name")} className="mb-2 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
        <PhoneInput defaultValue={newSup.mobile} onPhoneChange={(m) => setNewSup((v) => ({ ...v, mobile: m }))} placeholder={t("Phone number")} className="!h-14 !rounded-r-2xl !text-[18px]" wrapClassName="mb-3" />
        <button type="button" disabled={pending} onClick={addSupplier} className="h-14 w-full rounded-2xl bg-brand text-[18px] font-bold text-white active:scale-[.98] disabled:opacity-40">{pending ? t("Saving…") : t("Add and continue")}</button>
        <button type="button" onClick={() => setView("supplier")} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
      </>
    );
  } else if (view === "supplier" || !supplier) {
    body = (
      <>
        <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("Who did you buy from?")}</div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search supplier by name or phone")} className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
        {canAddSupplier && (
          <button type="button" onClick={startNewSupplier} className="mb-2 flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-soft text-[17px] font-semibold text-brand-2 active:scale-[.98]">+ {t("New supplier")}</button>
        )}
        <div className="grid max-h-[50vh] gap-2 overflow-auto">
          {suppliers === null && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {suppliers?.length === 0 && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
          {suppliers?.map((sp) => (
            <button key={sp.id} type="button" onClick={() => pickSupplier(sp)} className="flex min-h-[60px] items-center justify-between rounded-2xl bg-white px-4 text-left ring-1 ring-line active:bg-brand-soft">
              <span className="min-w-0">
                <span className="block truncate text-[17px] font-semibold">{sp.name}</span>
                {sp.sub && <span className="block text-[14px] text-ink-soft">{sp.sub}</span>}
              </span>
              {Math.abs(Number(sp.due)) > 0.005 && (
                <span className="ml-3 shrink-0 text-right">
                  <span className="block text-[12.5px] text-ink-soft">{Number(sp.due) < 0 ? t("Paid ahead") : t("You owe")}</span>
                  <span className={`block text-[17px] font-bold tabular-nums ${Number(sp.due) > 0 ? "text-stop" : "text-ink-soft"}`}>{fmt(Math.abs(Number(sp.due)).toFixed(2), sym)}</span>
                </span>
              )}
            </button>
          ))}
        </div>
        {supplier && <button type="button" onClick={() => setView("bill")} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>}
      </>
    );
  } else if (view === "items") {
    body = (
      <>
        <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("What did you buy?")}</div>
        <div className="mb-3 flex items-center gap-2">
          <input autoFocus value={iq} onChange={(e) => setIq(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void resolveScan(iq); } }} placeholder={t("Search or scan")} className="h-14 min-w-0 flex-1 rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
          <CameraScan label="" title={t("Scan a barcode with the camera")} onScan={(code) => void addScanned(code)} className="!h-14 !w-14 shrink-0 !rounded-2xl" />
        </div>
        {canAddProduct && items?.length === 0 && looksLikeBarcode(iq) && (
          <button type="button" onClick={() => setNewCode(iq.trim())} className="mb-3 h-14 w-full rounded-2xl bg-brand-soft text-[16px] font-semibold text-accent ring-1 ring-[#c9d9f8] active:scale-[.98]">{t("+ New product with barcode {code}", { code: iq.trim() })}</button>
        )}
        <div className="grid max-h-[55vh] grid-cols-2 gap-2 overflow-auto sm:grid-cols-3">
          {items === null && <div className="col-span-full py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {items?.length === 0 && <div className="col-span-full py-6 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
          {items?.map((it, i) => (<Fragment key={it.variationId}>
            {it.fromSupplier && i === 0 && supplier && <div className="col-span-full px-1 text-[13px] font-semibold text-brand-2">{t("Bought from {name} before", { name: supplier.name })}</div>}
            {!it.fromSupplier && i > 0 && items[i - 1]!.fromSupplier && <div className="col-span-full mt-1 px-1 text-[13px] font-semibold text-ink-soft">{t("All items")}</div>}
            <button type="button" onClick={() => openItem(it)} className={`flex min-h-[72px] flex-col items-center justify-center rounded-2xl px-2 py-2 text-center ring-1 active:bg-brand-soft ${it.fromSupplier ? "bg-brand-soft/50 ring-[#c9d9f8]" : "bg-white ring-line"} ${it.blocked ? "opacity-50" : ""}`}>
              <span className="line-clamp-2 break-words text-[16px] font-semibold">{it.name}</span>
              {Number(it.price) > 0 && <span className="text-[13px] text-ink-soft">{t("last {price}", { price: fmt(it.price, sym) })}{it.unit ? ` / ${it.unit}` : ""}</span>}
            </button>
          </Fragment>))}
        </div>
        <button type="button" onClick={() => setView("bill")} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
      </>
    );
  } else if (view === "entry" && entry) {
    const set = (k: "qty" | "price", v: string) => setEntry((e) => (e ? { ...e, line: { ...e.line, [k]: clean(v) } } : e));
    body = (
      <>
        <div className="mb-3 rounded-2xl bg-zebra px-4 py-3 text-[18px] font-semibold">{entry.line.name}</div>
        <label className="mb-1 block text-[14px] font-semibold text-ink-soft">{t("Quantity")}{entry.line.unit ? ` (${entry.line.unit})` : ""}</label>
        <input autoFocus value={entry.line.qty} onChange={(e) => set("qty", e.target.value)} inputMode="decimal" placeholder="0" className="mb-3 h-16 w-full rounded-2xl border border-line px-4 text-[28px] font-bold tabular-nums outline-none focus:border-accent" />
        <label className="mb-1 block text-[14px] font-semibold text-ink-soft">{t("Price paid per {unit}", { unit: entry.line.unit ?? t("item") })}</label>
        <input value={entry.line.price} onChange={(e) => set("price", e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveEntry(); }} inputMode="decimal" placeholder="0" className="mb-3 h-16 w-full rounded-2xl border border-line px-4 text-[28px] font-bold tabular-nums outline-none focus:border-accent" />
        <div className="mb-3 flex items-center justify-between rounded-2xl bg-zebra px-5 py-3">
          <span className="text-[16px] font-semibold">{t("Amount")}</span>
          <span className="text-[30px] font-black tabular-nums leading-none">{fmt(lineTotal(entry.line).toFixed(2), sym)}</span>
        </div>
        <button type="button" onClick={saveEntry} className="h-14 w-full rounded-2xl bg-brand text-[18px] font-bold text-white active:scale-[.98]">{entry.index >= 0 ? t("Update") : t("Add")}</button>
        <button type="button" onClick={() => { setEntry(null); setView(entry.index >= 0 ? "bill" : "items"); }} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
      </>
    );
  } else {
    body = (
      <>
        {supplierChip}
        <div className="mb-2 flex items-center gap-2 rounded-2xl bg-brand-soft/60 px-3 py-2 text-[14px] text-ink-soft">
          <span className="min-w-0 flex-1">{t("Scan each item's barcode to add it — no need to tap anything")}</span>
          <CameraScan label="" title={t("Scan a barcode with the camera")} onScan={(code) => void addScanned(code)} className="!h-10 !w-10 shrink-0 !rounded-xl" />
        </div>
        <div className="mb-2 grid max-h-[34vh] gap-2 overflow-auto">
          {lines.map((l, i) => (
            <div key={l.variationId} className="flex items-center gap-2 rounded-2xl bg-white px-3 py-2 ring-1 ring-line">
              <button type="button" onClick={() => { setEntry({ index: i, line: l }); setView("entry"); }} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[16px] font-semibold">{l.name}</span>
                <span className="block text-[14px] tabular-nums text-ink-soft">{l.qty}{l.unit ? ` ${l.unit}` : ""} × {fmt(num(l.price).toFixed(2), sym)}</span>
              </button>
              <span className="text-[17px] font-bold tabular-nums">{fmt(lineTotal(l).toFixed(2), sym)}</span>
              <button type="button" onClick={() => removeLine(i)} aria-label={t("Remove {name}", { name: l.name })} className="h-10 w-10 rounded-xl text-[18px] text-ink-soft active:bg-zebra">✕</button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setView("items")} className="mb-3 flex h-14 w-full items-center justify-center rounded-2xl bg-brand-soft text-[17px] font-semibold text-brand-2 active:scale-[.98]">+ {t("Add item")}</button>
        <input value={billNo} onChange={(e) => setBillNo(e.target.value.slice(0, 60))} placeholder={t("Supplier's bill no. (optional)")} className="mb-3 h-12 w-full rounded-2xl border border-line px-4 text-[16px] outline-none focus:border-accent" />
        {canAttachBill && <BillPicker value={bills} onChange={setBills} large />}
        <div className="mb-2 flex items-center justify-between rounded-2xl bg-zebra px-5 py-3">
          <span className="text-[16px] font-semibold">{t("Total")}</span>
          <span className="text-[34px] font-black tabular-nums leading-none">{fmt(total.toFixed(2), sym)}</span>
        </div>
        {ordered.length > 0 && (
          <>
            <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("Pay with")}</div>
            <div className={`mb-3 grid gap-2 ${ordered.length === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
              {ordered.map((m) => (
                <button key={m.id} type="button" onClick={() => setMethodId(m.id)} className={`h-14 rounded-2xl text-[17px] font-bold transition active:scale-95 ${methodId === m.id ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>
                  {ICON[m.kind] ?? "💰"} {t(m.name)}
                </button>
              ))}
            </div>
          </>
        )}
        <div className={`grid gap-2 ${ordered.length > 0 ? "grid-cols-[1.6fr_1fr]" : ""}`}>
          {ordered.length > 0 && (
            <button type="button" disabled={pending || !lines.length || !method} onClick={() => save(false)} className="h-[68px] rounded-2xl bg-accent px-3 text-[20px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
              {pending ? t("Saving…") : t("✓ PAY NOW {amount}", { amount: fmt(total.toFixed(2), sym) })}
            </button>
          )}
          <button type="button" disabled={pending || !lines.length} onClick={() => save(true)} className="flex h-[68px] flex-col items-center justify-center rounded-2xl bg-white px-2 text-brand-2 ring-2 ring-brand/40 active:scale-[.98] disabled:opacity-40">
            <span className="text-[18px] font-black">📒 {t("ON CREDIT")}</span>
            <span className="text-[12px] font-medium text-ink-soft">{t("Not paid — add to what you owe")}</span>
          </button>
        </div>
      </>
    );
  }

  return (
    <Sheet title={title} onClose={onClose} width="w-[560px]" zIndex="z-[160]">
      {body}
      {newCode && <QuickProductModal code={newCode} onClose={() => setNewCode(null)} onCreated={fromNewProduct} />}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}
