"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { saveSale, searchCustomersAction, quickAddCustomerAction, loadDraftAction, deleteDraftAction } from "@/lib/services/sales";
import { createSalesOrder, invoiceFromOrder } from "@/lib/services/sales-orders";
import type { posCatalog, parkedSales } from "@/lib/services/sales";
import type { pendingOrders, listKitchenStations } from "@/lib/services/sales-orders";
import { Badge, Button, Input, Kbd, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";

type Catalog = Awaited<ReturnType<typeof posCatalog>>;
type Item = Catalog["items"][number];
type Parked = Awaited<ReturnType<typeof parkedSales>>;
type Pending = Awaited<ReturnType<typeof pendingOrders>>;
type Stations = Awaited<ReturnType<typeof listKitchenStations>>;
type Customer = Awaited<ReturnType<typeof searchCustomersAction>>[number];
type Line = {
  key: string;
  variationId: number;
  name: string;
  sku: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discountType: "" | "fixed" | "percentage";
  discountValue: number;
  taxCategoryId: number | null;
  taxRate: number;
  soldByWeight: boolean;
  requiresProcessing: boolean;
  note: string;
};
type Pay = { key: string; paymentMethodId: number; accountId: number | null; amount: string; tendered: string; referenceNo: string };

const D = (v: number | string) => new Decimal(v || 0);
function lineMath(l: Line) {
  const before = D(l.unitPrice);
  const disc = l.discountType === "percentage" ? before.mul(l.discountValue).div(100) : D(l.discountValue);
  const inc = Decimal.max(before.minus(disc), 0);
  const exc = inc.div(D(l.taxRate).div(100).plus(1));
  return { inc, exc, total: inc.mul(l.quantity), tax: inc.minus(exc).mul(l.quantity) };
}

export function PosScreen({
  catalog,
  parked,
  pendingOrders = [],
  stations = [],
  locationId,
  locationName,
  sym,
  can,
  defaultPriceGroupId,
  roundToWhole,
  initialCustomer,
  register,
  requireRegister,
}: {
  register: { id: number; openedAt: string; cash: string; sales: number } | null;
  requireRegister: boolean;
  initialCustomer: Customer | null;
  catalog: Catalog;
  parked: Parked;
  pendingOrders?: Pending;
  stations?: Stations;
  locationId: number;
  locationName: string;
  sym: string;
  can: { discount: boolean; editPrice: boolean; credit: boolean; park: boolean; changePriceGroup: boolean };
  defaultPriceGroupId: number | null;
  roundToWhole: boolean;
}) {
  const router = useRouter();
  const [lines, setLines] = useState<Line[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(initialCustomer);
  const [priceGroupId, setPriceGroupId] = useState<number | null>(
    initialCustomer ? initialCustomer.priceGroupId ?? initialCustomer.groupPriceGroupId ?? defaultPriceGroupId : defaultPriceGroupId
  );
  const [draftId, setDraftId] = useState<number | null>(null);
  const [discountType, setDiscountType] = useState<"" | "fixed" | "percentage">("");
  const [discountValue, setDiscountValue] = useState("");
  const [cat, setCat] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [payOpen, setPayOpen] = useState(false);
  const [custOpen, setCustOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: number; docNo: string | null; change: string; total: string; tokenNo?: string | null } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Kitchen & Order Mode state
  const [orderType, setOrderType] = useState<"dine_in" | "takeaway" | "delivery" | null>(null);
  const [promisedMins, setPromisedMins] = useState<number>(10);
  const [stationId, setStationId] = useState<number | null>(stations[0]?.id ?? null);
  const [settleOrder, setSettleOrder] = useState<Pending[number] | null>(null);

  const isKitchenCart = lines.some((l) => l.requiresProcessing) || orderType != null;

  // ----- catalogue -----
  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    return catalog.items.filter(
      (i) => (cat == null || i.categoryId === cat) && (!t || i.name.toLowerCase().includes(t) || i.sku.toLowerCase().includes(t) || i.barcode === q.trim())
    );
  }, [catalog.items, cat, q]);

  const priceOf = useCallback((i: Item, pg: number | null = priceGroupId) => Number((pg != null && i.groupPrices[String(pg)]) || i.sellPriceInc), [priceGroupId]);

  const prevPg = useRef(priceGroupId);
  useEffect(() => {
    if (prevPg.current === priceGroupId) return;
    prevPg.current = priceGroupId;
    setLines((ls) => {
      return ls.map((l) => {
        const it = catalog.items.find((i) => i.variationId === l.variationId);
        return it ? { ...l, unitPrice: priceOf(it, priceGroupId) } : l;
      });
    });
  }, [priceGroupId, catalog.items, priceOf]);

  const add = useCallback(
    (i: Item, qty = 1) => {
      setLines((ls) => {
        const ex = ls.find((l) => l.variationId === i.variationId);
        if (ex) return ls.map((l) => (l === ex ? { ...l, quantity: +(l.quantity + qty).toFixed(3) } : l));
        return [
          ...ls,
          {
            key: `${i.variationId}-${Date.now()}`,
            variationId: i.variationId,
            name: i.name + (i.variation !== "DEFAULT" ? ` · ${i.variation}` : ""),
            sku: i.sku,
            unit: i.unit ?? "",
            quantity: qty,
            unitPrice: priceOf(i),
            discountType: "",
            discountValue: 0,
            taxCategoryId: i.taxCategoryId,
            taxRate: i.taxRate,
            soldByWeight: !!i.soldByWeight,
            requiresProcessing: !!i.requiresProcessing,
            note: "",
          },
        ];
      });
      setDone(null);
    },
    [priceOf]
  );

  const setLine = (k: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const onSearchEnter = () => {
    const exact = catalog.items.find((i) => i.barcode && i.barcode === q.trim());
    const pick = exact ?? items[0];
    if (pick) {
      add(pick);
      setQ("");
    }
  };

  // ----- totals -----
  const sub = lines.reduce((a, l) => a.plus(lineMath(l).total), new Decimal(0));
  const tax = lines.reduce((a, l) => a.plus(lineMath(l).tax), new Decimal(0));
  const disc = discountType === "percentage" ? sub.mul(D(discountValue)).div(100) : D(discountValue);
  const raw = Decimal.max(sub.minus(disc), 0);
  const total = roundToWhole ? raw.toDecimalPlaces(0) : raw.toDecimalPlaces(2);

  // ----- actions -----
  const clear = useCallback(() => {
    setLines([]);
    setCustomer(null);
    setDraftId(null);
    setDiscountType("");
    setDiscountValue("");
    setPayOpen(false);
    setOrderType(null);
  }, []);

  const handleSubmit = async (status: "draft" | "final", payments: Pay[]) => {
    if (!lines.length) return;
    setBusy(true);

    if (isKitchenCart && status === "final") {
      // Kitchen order with advance payments or direct send
      const r = await createSalesOrder({
        status: "confirmed",
        locationId,
        contactId: customer?.id ?? null,
        priceGroupId,
        orderType: orderType ?? "takeaway",
        promisedMins,
        stationId,
        tableId: null,
        covers: null,
        notes: null,
        staffNote: null,
        discountType: discountType || null,
        discountValue: Number(discountValue || 0),
        shippingCharges: 0,
        lines: lines.map((l) => ({
          variationId: l.variationId,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          priceMode: "inclusive",
          discountType: l.discountType || null,
          discountValue: l.discountValue,
          taxCategoryId: l.taxCategoryId,
          isKitchenItem: l.requiresProcessing,
          kitchenNote: l.note || null,
        })),
        payments: payments
          .filter((p) => Number(p.amount) > 0)
          .map((p) => ({
            paymentMethodId: p.paymentMethodId,
            accountId: p.accountId,
            amount: Number(p.amount),
            referenceNo: p.referenceNo || null,
            tendered: p.tendered ? Number(p.tendered) : null,
          })),
      });
      setBusy(false);
      if (!r.ok) {
        toast(r.error.message, "error");
        return;
      }
      toast(`Order sent to kitchen · Token #${r.data.tokenNo ?? r.data.id}`);
      setDone({ id: r.data.id, docNo: r.data.docNo, change: "0.00", total: total.toFixed(2), tokenNo: r.data.tokenNo });
      clear();
      router.refresh();
      return;
    }

    // Direct sale (standard POS)
    const r = await saveSale({
      id: draftId,
      status,
      subType: "pos",
      contactId: customer?.id ?? null,
      locationId,
      priceGroupId,
      docDate: null,
      referenceNo: null,
      notes: null,
      discountType: discountType || null,
      discountValue: Number(discountValue || 0),
      shippingCharges: 0,
      otherCharges: [],
      lines: lines.map((l) => ({
        variationId: l.variationId,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        priceMode: "inclusive",
        discountType: l.discountType || null,
        discountValue: l.discountValue,
        taxCategoryId: l.taxCategoryId,
        layerId: null,
        note: l.note || null,
      })),
      payments: payments
        .filter((p) => Number(p.amount) > 0)
        .map((p) => ({
          paymentMethodId: p.paymentMethodId,
          accountId: p.accountId,
          amount: Number(p.amount),
          referenceNo: p.referenceNo || null,
          tendered: p.tendered ? Number(p.tendered) : null,
        })),
    });
    setBusy(false);
    if (!r.ok) {
      toast(r.error.message, "error");
      return;
    }
    if (status === "draft") {
      toast("Parked");
      clear();
      router.refresh();
      return;
    }
    setDone({ id: r.data.id, docNo: r.data.docNo, change: r.data.change, total: r.data.grandTotal });
    clear();
    router.refresh();
  };

  const resume = async (id: number) => {
    const d = await loadDraftAction(id);
    if (!d) return toast("Draft no longer exists", "error");
    setDraftId(d.id);
    setPriceGroupId(d.priceGroupId ?? defaultPriceGroupId);
    setDiscountType((d.discountType as "" | "fixed" | "percentage") ?? "");
    setDiscountValue(Number(d.discountValue) ? String(Number(d.discountValue)) : "");
    setLines(
      d.lines.map((l, i) => ({
        key: `${l.variationId}-${i}`,
        variationId: l.variationId,
        name: l.name,
        sku: l.sku,
        unit: l.unit,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountType: (l.discountType as "" | "fixed" | "percentage") ?? "",
        discountValue: l.discountValue,
        taxCategoryId: l.taxCategoryId,
        taxRate: l.taxRate,
        soldByWeight: false,
        requiresProcessing: false,
        note: l.note ?? "",
      }))
    );
    if (d.contactId) {
      const c = (await searchCustomersAction("")).find((x) => x.id === d.contactId) ?? null;
      setCustomer(c && !c.isDefault ? c : null);
    }
    setDone(null);
  };

  const handleSubmitRef = useRef(handleSubmit);
  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  });

  // ----- hotkeys -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "F9") {
        e.preventDefault();
        if (lines.length) setPayOpen(true);
      } else if (e.key === "F4") {
        e.preventDefault();
        setCustOpen(true);
      } else if (e.key === "F6") {
        e.preventDefault();
        if (can.park && lines.length) void handleSubmitRef.current("draft", []);
      } else if (e.key === "F3") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === "Escape" && !payOpen && !custOpen && !settleOrder) {
        if (lines.length && confirm("Clear the cart?")) clear();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lines.length, payOpen, custOpen, settleOrder, can.park, clear]);

  const topCats = catalog.categories.filter((c) => !c.parentId);

  const mainCatalog = (
    <section className="flex min-w-0 flex-1 flex-col border-r border-line bg-app">
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
        <div className="relative flex-1">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft">
            <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
          </svg>
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onSearchEnter();
              }
            }}
            autoFocus
            placeholder="Search or scan barcode… (Enter adds the first match)"
            className="h-10 w-full rounded-md border border-line bg-white pl-8 pr-12 text-[14px] focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
          />
          <span className="absolute right-2 top-1/2 -translate-y-1/2">
            <Kbd>F3</Kbd>
          </span>
        </div>
        <div className="text-[12px] text-ink-soft">{items.length} items</div>
      </div>
      <div className="flex gap-1 overflow-x-auto border-b border-line bg-white px-3 py-1.5">
        <button onClick={() => setCat(null)} className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat == null ? "bg-brand text-white" : "bg-zebra hover:bg-line-soft"}`}>
          All
        </button>
        {topCats.map((c) => (
          <button key={c.id} onClick={() => setCat(c.id)} className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat === c.id ? "bg-brand text-white" : "bg-zebra hover:bg-line-soft"}`}>
            {c.name}
          </button>
        ))}
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-auto p-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {items.map((i) => {
          const out = i.manageStock && i.stock <= 0;
          return (
            <button
              key={i.variationId}
              onClick={() => add(i, 1)}
              className={`group flex h-24 flex-col justify-between rounded-lg border border-line bg-white p-2.5 text-left shadow-[var(--shadow)] hover:border-brand hover:bg-brand-soft active:scale-[.98] ${out ? "opacity-60" : ""}`}
            >
              <div className="line-clamp-2 text-[13px] font-semibold leading-tight">
                {i.name}
                {i.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> · {i.variation}</span>}
              </div>
              <div className="flex items-end justify-between">
                <span className="text-[15px] font-bold tabular-nums text-brand-2">
                  {fmt(priceOf(i), sym)}
                  <span className="text-[10.5px] font-medium text-ink-soft">/{i.unit}</span>
                </span>
                <span className="text-[10.5px] text-ink-soft">
                  {i.manageStock ? out ? <Badge tone="red">out</Badge> : `${i.stock} ${i.unit}` : ""}
                  {i.requiresProcessing ? " ✂" : ""}
                </span>
              </div>
            </button>
          );
        })}
        {items.length === 0 && <div className="col-span-full py-10 text-center text-ink-soft">No products match.</div>}
      </div>
    </section>
  );

  const cart = (
    <aside className="flex w-[clamp(320px,40%,440px)] shrink-0 flex-col bg-white">
      {/* Customer + Price group header */}
      <div className="flex items-center gap-2 border-b border-line p-2">
        <button onClick={() => setCustOpen(true)} className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-left hover:bg-zebra">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[12px] font-bold text-brand-2">{(customer?.name ?? "W")[0]}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold">{customer?.name ?? "Walk-in customer"}</span>
            <span className="block truncate text-[11px] text-ink-soft">{customer ? `${customer.mobile}${Number(customer.due) ? ` · due ${fmt(customer.due, sym)}` : ""}` : "tap to pick a customer"}</span>
          </span>
          <Kbd>F4</Kbd>
        </button>
        {can.changePriceGroup && (
          <Select value={priceGroupId ?? ""} onChange={(e) => setPriceGroupId(e.target.value ? Number(e.target.value) : null)} className="!h-[38px] !w-28 !px-1.5" title="Price group">
            <option value="">Default price</option>
            {catalog.priceGroups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </Select>
        )}
      </div>

      {/* Order Mode selector: Dine-in, Takeaway, Delivery + Station */}
      <div className="flex flex-col gap-1.5 border-b border-line bg-zebra/50 px-3 py-2 text-[12px]">
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 font-medium text-ink-soft">
            <span>Type:</span>
            {(["dine_in", "takeaway", "delivery"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setOrderType(orderType === t ? null : t)}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  orderType === t ? "bg-brand text-white" : "bg-white text-ink border border-line hover:bg-line-soft"
                }`}
              >
                {t === "dine_in" ? "Dine-in" : t === "takeaway" ? "Takeaway" : "Delivery"}
              </button>
            ))}
          </div>
          {isKitchenCart && stations.length > 1 && (
            <Select value={stationId ?? ""} onChange={(e) => setStationId(Number(e.target.value) || null)} className="!h-6 !text-[11px] !w-28">
              {stations.map((st) => (
                <option key={st.id} value={st.id}>{st.name}</option>
              ))}
            </Select>
          )}
        </div>
        {isKitchenCart && (
          <div className="flex items-center gap-1.5 text-[11px] text-ink-soft">
            <span>Ready in:</span>
            {[10, 20, 30, 60].map((m) => (
              <button
                key={m}
                onClick={() => setPromisedMins(m)}
                className={`rounded px-1.5 py-0.5 ${promisedMins === m ? "bg-brand/10 font-bold text-brand" : "hover:underline"}`}
              >
                +{m}m
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Cart lines */}
      <div className="min-h-0 flex-1 overflow-auto">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-ink-soft p-4 text-center">
            <Icon name="pos" className="h-8 w-8 text-line" />
            <p className="text-[13px]">Cart is empty — tap a product or scan.</p>
            {pendingOrders.length > 0 && <p className="text-[12px] font-medium text-brand">{pendingOrders.length} pending kitchen order(s) below.</p>}
          </div>
        ) : (
          <table className="dt">
            <tbody>
              {lines.map((l) => {
                const m = lineMath(l);
                return (
                  <tr key={l.key}>
                    <td className="!py-1.5">
                      <div className="flex items-center gap-1 text-[13px] font-medium leading-tight">
                        <span>{l.name}</span>
                        {l.requiresProcessing && <Badge tone="amber">kitchen</Badge>}
                      </div>
                      <div className="text-[11px] text-ink-soft">
                        {fmt(l.unitPrice, sym)}/{l.unit}
                        {l.discountValue > 0 && ` · −${l.discountValue}${l.discountType === "percentage" ? "%" : ""}`}
                        {l.taxRate ? ` · GST ${l.taxRate}%` : ""}
                      </div>
                    </td>
                    <td className="w-32 !py-1.5">
                      <div className="flex items-center gap-1">
                        <button onClick={() => setLine(l.key, { quantity: Math.max(l.soldByWeight ? 0.1 : 1, +(l.quantity - (l.soldByWeight ? 0.5 : 1)).toFixed(3)) })} className="h-7 w-7 rounded-md border border-line hover:bg-zebra">
                          −
                        </button>
                        <input
                          value={l.quantity}
                          onChange={(e) => setLine(l.key, { quantity: Number(e.target.value) || 0 })}
                          onFocus={(e) => e.target.select()}
                          inputMode="decimal"
                          className="h-7 w-14 rounded-md border border-line text-center text-[13px] font-semibold tabular-nums"
                        />
                        <button onClick={() => setLine(l.key, { quantity: +(l.quantity + (l.soldByWeight ? 0.5 : 1)).toFixed(3) })} className="h-7 w-7 rounded-md border border-line hover:bg-zebra">
                          +
                        </button>
                      </div>
                    </td>
                    <td className="w-24 !py-1.5 text-right font-semibold tabular-nums">{fmt(m.total, sym)}</td>
                    <td className="w-8 !px-1 !py-1.5 text-center">
                      <button onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="rounded px-1 text-ink-soft hover:bg-red-50 hover:text-red-700">
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pending bills & parked bills panel */}
      {(pendingOrders.length > 0 || parked.length > 0) && lines.length === 0 && (
        <div className="border-t border-line p-2.5 max-h-48 overflow-auto">
          {pendingOrders.length > 0 && (
            <div className="mb-2">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-brand">Pending kitchen orders</div>
              <div className="flex flex-wrap gap-1.5">
                {pendingOrders.map((p) => {
                  const isReady = p.status === "ready";
                  return (
                    <button
                      key={p.id}
                      onClick={() => setSettleOrder(p)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] text-left transition hover:scale-[1.02] ${
                        isReady ? "border-green-300 bg-green-50 text-green-900 font-bold" : "border-line bg-zebra text-ink"
                      }`}
                    >
                      <span className="font-mono font-bold">#{p.tokenNo ?? p.id}</span>
                      <span>·</span>
                      <span className="truncate max-w-[80px]">{p.customer ?? "Walk-in"}</span>
                      <span>·</span>
                      <span className="tabular-nums">{fmt(p.grandTotal, sym)}</span>
                      <Badge tone={isReady ? "green" : p.kitchenStatus === "preparing" ? "amber" : "blue"}>
                        {isReady ? "Ready" : p.kitchenStatus === "preparing" ? "Cooking" : "Sent"}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {parked.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Parked sales</div>
              <div className="flex flex-wrap gap-1.5">
                {parked.map((p) => (
                  <span key={p.id} className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 text-[12px]">
                    <button onClick={() => void resume(p.id)} className="px-2 py-1 font-medium text-amber-800 hover:underline">
                      {p.customer ?? "Walk-in"} · {fmt(p.grandTotal, sym)}
                    </button>
                    <button
                      onClick={async () => {
                        await deleteDraftAction(p.id);
                        router.refresh();
                      }}
                      className="px-1.5 text-amber-700 hover:text-red-700"
                      title="Discard"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Cart footer */}
      <div className="border-t border-line bg-zebra p-3">
        <div className="mb-1 flex items-center justify-between text-[12.5px] text-ink-soft">
          <span>Subtotal · {lines.length} {lines.length === 1 ? "item" : "items"}</span>
          <span className="tabular-nums">{fmt(sub, sym)}</span>
        </div>
        <div className="mb-1 flex items-center justify-between text-[12.5px] text-ink-soft">
          <span>Tax included</span>
          <span className="tabular-nums">{fmt(tax, sym)}</span>
        </div>
        {can.discount && (
          <div className="mb-1 flex items-center justify-between gap-2 text-[12.5px] text-ink-soft">
            <span>Discount</span>
            <span className="flex items-center gap-1">
              <Select value={discountType} onChange={(e) => setDiscountType(e.target.value as "" | "fixed" | "percentage")} className="!h-7 !w-14 !px-1 !text-[12px]">
                <option value="">—</option>
                <option value="percentage">%</option>
                <option value="fixed">{sym}</option>
              </Select>
              <Input value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className="!h-7 !w-16 text-right !text-[12px]" inputMode="decimal" disabled={!discountType} />
              <span className="w-16 text-right tabular-nums text-green-700">−{fmt(disc, sym)}</span>
            </span>
          </div>
        )}
        <div className="mt-1 flex items-end justify-between">
          <span className="text-[13px] font-semibold text-ink-soft">{isKitchenCart ? "EST. TOTAL" : "TOTAL"}</span>
          <span className="text-[30px] font-bold leading-none tabular-nums text-ink">{fmt(total, sym)}</span>
        </div>

        {/* Buttons: Send / Send & Pay / Park / Pay */}
        <div className="mt-3 grid grid-cols-5 gap-2">
          {can.park ? (
            <Button variant="secondary" className="col-span-1 !h-11" disabled={!lines.length || busy} onClick={() => void handleSubmit("draft", [])} hotkey="F6" title="Park cart">
              Park
            </Button>
          ) : (
            <span className="col-span-1" />
          )}

          {isKitchenCart ? (
            <>
              <Button
                variant="primary"
                className="col-span-2 !h-11 !text-[14px]"
                disabled={!lines.length || busy}
                onClick={() => void handleSubmit("final", [])}
              >
                Send
              </Button>
              <Button
                variant="money"
                className="col-span-2 !h-11 !text-[14px]"
                disabled={!lines.length || busy}
                onClick={() => setPayOpen(true)}
                hotkey="F9"
              >
                Send & Pay
              </Button>
            </>
          ) : (
            <Button
              variant="money"
              className="col-span-4 !h-11 !text-[15px]"
              disabled={!lines.length || busy}
              onClick={() => setPayOpen(true)}
              hotkey="F9"
            >
              Pay {fmt(total, sym)}
            </Button>
          )}
        </div>
      </div>
    </aside>
  );

  return (
    <div className="-m-4 flex h-[calc(100%+2rem)] min-h-0 flex-col">
      <header className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-white px-3 shadow-[var(--shadow)]">
        <span className="text-[14px] font-semibold tracking-tight">Sell</span>
        <span className="text-[12px] text-ink-soft">{locationName}</span>
        {draftId && <Badge tone="amber">resumed parked bill #{draftId}</Badge>}
        <a href="/register" className="ml-2 inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-0.5 text-[12px] hover:bg-zebra" title="Cash register">
          {register ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              Register #{register.id} · {register.sales} bills · drawer {fmt(register.cash, sym)}
            </>
          ) : (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              {requireRegister ? "Register closed — open to bill" : "No register open"}
            </>
          )}
        </a>
        <span className="flex-1" />
        <span className="hidden gap-3 text-[11px] text-ink-soft xl:flex">
          <span><Kbd>F3</Kbd> Search</span>
          <span><Kbd>F4</Kbd> Customer</span>
          <span><Kbd>F6</Kbd> Park</span>
          <span><Kbd>F9</Kbd> {isKitchenCart ? "Send & Pay" : "Pay"}</span>
          <span><Kbd>Esc</Kbd> Clear</span>
        </span>
      </header>
      <div className="flex min-h-0 flex-1">
        {mainCatalog}
        {cart}
      </div>
      {custOpen && (
        <CustomerSheet
          current={customer}
          onClose={() => setCustOpen(false)}
          onPick={(c) => {
            setCustomer(c && !c.isDefault ? c : null);
            if (c && !c.isDefault) setPriceGroupId(c.priceGroupId ?? c.groupPriceGroupId ?? defaultPriceGroupId);
            else setPriceGroupId(defaultPriceGroupId);
            setCustOpen(false);
          }}
          sym={sym}
        />
      )}
      {payOpen && (
        <PaySheet
          total={total.toFixed(2)}
          sym={sym}
          methods={catalog.methods}
          customer={customer}
          canCredit={can.credit}
          busy={busy}
          title={isKitchenCart ? "Send & Pay (Advance)" : "Collect payment"}
          onClose={() => setPayOpen(false)}
          onConfirm={(pays) => void handleSubmit("final", pays)}
        />
      )}
      {settleOrder && (
        <SettleOrderSheet
          order={settleOrder}
          sym={sym}
          methods={catalog.methods}
          canCredit={can.credit}
          busy={busy}
          onClose={() => setSettleOrder(null)}
          onConfirm={async (pays) => {
            setBusy(true);
            const r = await invoiceFromOrder({
              orderId: settleOrder.id,
              payments: pays
                .filter((p) => Number(p.amount) > 0)
                .map((p) => ({
                  paymentMethodId: p.paymentMethodId,
                  accountId: p.accountId,
                  amount: Number(p.amount),
                  referenceNo: p.referenceNo || null,
                  tendered: p.tendered ? Number(p.tendered) : null,
                })),
            });
            setBusy(false);
            if (!r.ok) {
              toast(r.error.message, "error");
              return;
            }
            toast(`Bill finalized for Token #${settleOrder.tokenNo ?? settleOrder.id}`);
            setSettleOrder(null);
            setDone({
              id: r.data.id,
              docNo: r.data.docNo,
              change: r.data.change ?? "0.00",
              total: r.data.grandTotal,
              tokenNo: settleOrder.tokenNo,
            });
            router.refresh();
          }}
        />
      )}
      {done && <DoneSheet done={done} sym={sym} onNew={() => { setDone(null); searchRef.current?.focus(); }} />}
    </div>
  );
}

function Sheet({ title, children, onClose, width = "w-[520px]" }: { title: string; children: React.ReactNode; onClose: () => void; width?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-title/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`${width} max-h-[92vh] overflow-auto rounded-lg border border-line bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)]`}>
        <header className="flex h-10 items-center justify-between border-b border-line-soft px-4 text-[14px] font-semibold">
          {title}
          <button onClick={onClose} className="rounded px-1.5 text-ink-soft hover:bg-zebra">✕</button>
        </header>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

function CustomerSheet({ current, onClose, onPick, sym }: { current: Customer | null; onClose: () => void; onPick: (c: Customer | null) => void; sym: string }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  useEffect(() => {
    let on = true;
    const t = setTimeout(async () => {
      const r = await searchCustomersAction(q);
      if (on) setRows(r);
    }, q ? 150 : 0);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <Sheet title="Customer" onClose={onClose}>
      <Input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Mobile number or name…"
        inputMode="tel"
        className="!h-10 mb-2 !text-[14px]"
        onKeyDown={(e) => {
          if (e.key === "Enter" && rows[0]) onPick(rows[0]);
        }}
      />
      <ul className="max-h-72 divide-y divide-line-soft overflow-auto rounded-md border border-line">
        {rows.map((c) => (
          <li key={c.id}>
            <button
              onClick={() => onPick(c)}
              className={`flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-brand-soft ${current?.id === c.id ? "bg-brand-soft" : ""}`}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-zebra text-[12px] font-bold">{c.name[0]}</span>
              <span className="flex-1">
                <span className="block text-[13px] font-medium">
                  {c.name}
                  {c.isDefault && <Badge tone="blue">walk-in</Badge>}
                </span>
                <span className="block text-[11px] text-ink-soft">
                  {c.mobile}
                  {c.code ? ` · ${c.code}` : ""}
                </span>
              </span>
              {Number(c.due) > 0 && <span className="text-[12px] tabular-nums text-amber-700">due {fmt(c.due, sym)}</span>}
            </button>
          </li>
        ))}
        {rows.length === 0 && <li className="px-3 py-3 text-[12.5px] text-ink-soft">No match.</li>}
      </ul>
      {!adding ? (
        <button
          onClick={() => {
            setAdding(true);
            if (/^\d{6,}$/.test(q)) setMobile(q);
            else setName(q);
          }}
          className="mt-2 text-[12.5px] font-medium text-brand hover:underline"
        >
          + New customer
        </button>
      ) : (
        <form
          className="mt-3 flex items-end gap-2 rounded-md border border-line bg-zebra p-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await quickAddCustomerAction({ name, mobile });
            if (!r.ok) return toast(r.error.message, "error");
            const c = (await searchCustomersAction(mobile)).find((x) => x.id === r.data.id);
            if (c) onPick(c);
          }}
        >
          <label className="flex-1 text-[11.5px] text-ink-soft">
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label className="flex-1 text-[11.5px] text-ink-soft">
            Mobile
            <Input value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="tel" required />
          </label>
          <Button type="submit">Add</Button>
        </form>
      )}
    </Sheet>
  );
}

function PaySheet({
  total,
  sym,
  methods,
  customer,
  canCredit,
  busy,
  title = "Collect payment",
  onClose,
  onConfirm,
}: {
  total: string;
  sym: string;
  methods: Catalog["methods"];
  customer: Customer | null;
  canCredit: boolean;
  busy: boolean;
  title?: string;
  onClose: () => void;
  onConfirm: (p: Pay[]) => void;
}) {
  const cashId = methods.find((m) => m.kind === "cash")?.id ?? methods[0]?.id ?? 0;
  const [pays, setPays] = useState<Pay[]>([{ key: "1", paymentMethodId: cashId, accountId: null, amount: total, tendered: "", referenceNo: "" }]);
  const paid = pays.reduce((a, p) => a.plus(D(p.amount)), new Decimal(0));
  const due = Decimal.max(D(total).minus(paid), 0);
  const cash = pays.find((p) => p.paymentMethodId === cashId);
  const change = cash && D(cash.tendered).gt(cash.amount) ? D(cash.tendered).minus(cash.amount) : new Decimal(0);
  const set = (k: string, p: Partial<Pay>) => setPays((ps) => ps.map((x) => (x.key === k ? { ...x, ...p } : x)));
  const isCredit = (id: number) => methods.find((m) => m.id === id)?.kind === "credit";

  const one = (methodId: number) => setPays(isCredit(methodId) ? [] : [{ key: "1", paymentMethodId: methodId, accountId: null, amount: total, tendered: "", referenceNo: "" }]);
  const creditMode = pays.length === 0;
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !(e.target as HTMLElement).closest("button")) {
        e.preventDefault();
        if (!busy && (due.lte(0.005) || (customer && canCredit))) onConfirm(pays);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [pays, due, busy, customer, canCredit, onConfirm]);

  const quick = [100, 200, 500, 1000, 2000].filter((v) => v >= Number(total) || v === 2000);

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="mb-3 flex items-end justify-between rounded-md bg-zebra px-4 py-3">
        <span className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">To collect</span>
        <span className="text-[34px] font-bold leading-none tabular-nums">{fmt(total, sym)}</span>
      </div>
      <div className="mb-3 grid grid-cols-4 gap-1.5">
        {methods
          .filter((m) => m.kind !== "credit" || (customer && canCredit))
          .map((m) => (
            <Button
              key={m.id}
              variant={(m.kind === "credit" ? creditMode : pays.length === 1 && pays[0]!.paymentMethodId === m.id) ? "primary" : "secondary"}
              className="!h-10"
              onClick={() => one(m.id)}
            >
              {m.name}
            </Button>
          ))}
        <Button
          variant={pays.length > 1 ? "primary" : "secondary"}
          className="!h-10"
          onClick={() =>
            setPays((ps) => [
              ...ps,
              {
                key: String(Date.now()),
                paymentMethodId: methods.find((m) => m.id !== ps[0]?.paymentMethodId)?.id ?? cashId,
                accountId: null,
                amount: due.toFixed(2),
                tendered: "",
                referenceNo: "",
              },
            ])
          }
        >
          Split
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        {pays.map((p) => {
          const m = methods.find((x) => x.id === p.paymentMethodId);
          return (
            <div key={p.key} className="grid grid-cols-[1fr_110px_1fr_28px] items-end gap-2 rounded-md border border-line p-2">
              <label className="text-[11px] text-ink-soft">
                Method
                <Select value={p.paymentMethodId} onChange={(e) => set(p.key, { paymentMethodId: Number(e.target.value) })} className="!h-8">
                  {methods
                    .filter((x) => x.kind !== "credit")
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                </Select>
              </label>
              <label className="text-[11px] text-ink-soft">
                Amount
                <Input value={p.amount} onChange={(e) => set(p.key, { amount: e.target.value })} inputMode="decimal" className="!h-8 text-right font-semibold tabular-nums" onFocus={(e) => e.target.select()} />
              </label>
              {m?.kind === "cash" ? (
                <label className="text-[11px] text-ink-soft">
                  Tendered
                  <Input ref={ref} autoFocus value={p.tendered} onChange={(e) => set(p.key, { tendered: e.target.value })} inputMode="decimal" placeholder="exact" className="!h-8 text-right tabular-nums" onFocus={(e) => e.target.select()} />
                </label>
              ) : (
                <label className="text-[11px] text-ink-soft">
                  {m?.kind === "card" ? "Last 4 / ref" : "Reference"}
                  <Input value={p.referenceNo} onChange={(e) => set(p.key, { referenceNo: e.target.value })} className="!h-8" />
                </label>
              )}
              <button onClick={() => setPays((ps) => (ps.length > 1 ? ps.filter((x) => x.key !== p.key) : ps))} className="h-8 rounded text-ink-soft hover:bg-red-50 hover:text-red-700" disabled={pays.length === 1}>
                ✕
              </button>
            </div>
          );
        })}
      </div>
      {creditMode && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-800">
          Whole amount goes on the account of <b>{customer?.name}</b>. {Number(customer?.due) > 0 && <>Current due {fmt(customer!.due, sym)}.</>}
        </div>
      )}
      {cash && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {quick.map((v) => (
            <Button key={v} variant="secondary" className="!h-8" onClick={() => set(cash.key, { tendered: String(v) })}>
              {sym}{v}
            </Button>
          ))}
          <Button variant="secondary" className="!h-8" onClick={() => set(cash.key, { tendered: cash.amount })}>
            Exact
          </Button>
        </div>
      )}
      <div className="mt-3 grid grid-cols-2 gap-3 text-[13px]">
        <div className="rounded-md bg-zebra px-3 py-2">
          <div className="text-[11px] uppercase tracking-wider text-ink-soft">Change</div>
          <div className="text-[20px] font-bold tabular-nums text-accent">{fmt(change, sym)}</div>
        </div>
        <div className={`rounded-md px-3 py-2 ${due.gt(0.005) ? "bg-amber-50" : "bg-zebra"}`}>
          <div className="text-[11px] uppercase tracking-wider text-ink-soft">{due.gt(0.005) ? "Left as credit" : "Balance"}</div>
          <div className={`text-[20px] font-bold tabular-nums ${due.gt(0.005) ? "text-amber-700" : ""}`}>{fmt(due, sym)}</div>
          {due.gt(0.005) && (
            <div className="text-[11px] text-amber-800">
              {customer ? (canCredit ? `Credit sale to ${customer.name}` : "You cannot make credit sales") : "Pick a customer for a credit sale"}
            </div>
          )}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-5 gap-2">
        <Button variant="secondary" className="col-span-2 !h-11" onClick={onClose} hotkey="Esc">
          Back
        </Button>
        <Button
          variant="money"
          className="col-span-3 !h-11 !text-[15px]"
          disabled={busy || (due.gt(0.005) && !(customer && canCredit))}
          onClick={() => onConfirm(pays)}
          hotkey="Enter"
        >
          {busy ? "Saving…" : due.gt(0.005) ? "Bill on credit" : "Bill & print"}
        </Button>
      </div>
    </Sheet>
  );
}

function SettleOrderSheet({
  order,
  sym,
  methods,
  canCredit,
  busy,
  onClose,
  onConfirm,
}: {
  order: Pending[number];
  sym: string;
  methods: Catalog["methods"];
  canCredit: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: (payments: Pay[]) => void;
}) {
  const balance = Decimal.max(D(order.grandTotal).minus(D(order.paidTotal)), 0);
  return (
    <Sheet title={`Collect & Bill — Token #${order.tokenNo ?? order.id}`} onClose={onClose}>
      <div className="mb-3 rounded-md bg-zebra p-3 text-[13px]">
        <div className="flex justify-between font-semibold">
          <span>Customer: {order.customer ?? "Walk-in"}</span>
          <span className="font-mono">Token #{order.tokenNo ?? order.id}</span>
        </div>
        <div className="mt-2 flex justify-between text-ink-soft">
          <span>Order total:</span>
          <span className="tabular-nums font-semibold text-ink">{fmt(order.grandTotal, sym)}</span>
        </div>
        {Number(order.paidTotal) > 0 && (
          <div className="flex justify-between text-green-700">
            <span>Advance already paid:</span>
            <span className="tabular-nums">−{fmt(order.paidTotal, sym)}</span>
          </div>
        )}
      </div>
      {balance.lte(0.005) ? (
        <div>
          <div className="rounded-md border border-green-200 bg-green-50 p-3 text-[13px] text-green-800 mb-4">
            ✓ Order is already fully prepaid. Click <b>Finalize bill</b> to print the receipt and mark it invoiced.
          </div>
          <div className="grid grid-cols-5 gap-2">
            <Button variant="secondary" className="col-span-2 !h-11" onClick={onClose}>Cancel</Button>
            <Button variant="money" className="col-span-3 !h-11 font-bold" disabled={busy} onClick={() => onConfirm([])}>
              {busy ? "Finalizing…" : "Finalize bill & print"}
            </Button>
          </div>
        </div>
      ) : (
        <PaySheet
          total={balance.toFixed(2)}
          sym={sym}
          methods={methods}
          customer={null}
          canCredit={canCredit}
          busy={busy}
          title={`Collect balance (${fmt(balance.toString(), sym)})`}
          onClose={onClose}
          onConfirm={onConfirm}
        />
      )}
    </Sheet>
  );
}

function DoneSheet({
  done,
  sym,
  onNew,
}: {
  done: { id: number; docNo: string | null; change: string; total: string; tokenNo?: string | null };
  sym: string;
  onNew: () => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        onNew();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onNew]);

  return (
    <Sheet title={done.tokenNo ? `Order Token #${done.tokenNo}` : "Sale complete"} onClose={onNew} width="w-[420px]">
      <div className="text-center">
        <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-green-50 text-2xl text-accent">✓</div>
        {done.tokenNo ? (
          <div className="mb-2">
            <span className="text-[12px] uppercase tracking-wider text-ink-soft">Token Number</span>
            <div className="text-[44px] font-black text-brand leading-none">#{done.tokenNo}</div>
          </div>
        ) : (
          <div className="font-mono text-[15px] font-semibold">{done.docNo}</div>
        )}
        <div className="mt-1 text-[28px] font-bold tabular-nums">{fmt(done.total, sym)}</div>
        {Number(done.change) > 0 && (
          <div className="mt-1 text-[15px] text-accent">
            Change to return: <b className="tabular-nums">{fmt(done.change, sym)}</b>
          </div>
        )}
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <Button variant="secondary" onClick={() => window.open(`/print/sales/${done.id}`, "_blank", "width=420,height=700")}>
          Print
        </Button>
        <Button variant="secondary" onClick={() => window.open(`/sales/${done.id}`, "_self")}>
          View
        </Button>
        <Button onClick={onNew} hotkey="Enter">
          New sale
        </Button>
      </div>
    </Sheet>
  );
}
