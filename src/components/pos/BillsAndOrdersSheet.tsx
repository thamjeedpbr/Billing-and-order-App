"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Badge, Button } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import { canEditOrder } from "@/lib/orders";
import { orderButtons, type OrderCan, type PosOrders } from "@/lib/pos-orders";
import { COMPLETE_BTN, ORDER_LOOK } from "./order-look";
import { Sheet } from "./Sheet";
import type { Parked, Pending } from "./types";
import { PhoneText } from "@/components/phone/PhoneText";
import { displayTimeZone } from "@/lib/format";
import { NewOrdersNotice } from "@/components/orders/OrderAlerts";
import { OnlineTag } from "@/components/documents/ListCells";

/** Past what was loaded, a search asks the server too (a short pause, the latest answer wins). `rows` are the finds for `q`. */
function useServerFind<T>(q: string, on: boolean, find?: (q: string) => Promise<T[]>) {
  const [found, setFound] = useState<{ q: string; rows: T[] } | null>(null);
  const seq = useRef(0);
  const ask = !!find && on && q.length >= 2;
  useEffect(() => {
    const n = ++seq.current;
    if (!ask) return;
    const h = setTimeout(() => {
      find!(q).then((rows) => rows, () => [] as T[]).then((rows) => { if (seq.current === n) setFound({ q, rows }); });
    }, 300);
    return () => clearTimeout(h);
  }, [q, ask, find]);
  return { rows: found?.q === q ? found.rows : null, looking: ask && found?.q !== q };
}

/** Local matches first, then the server's finds once each. */
function withFound<T extends { id: number }>(local: T[], found: T[] | null) {
  if (!found) return local;
  const ids = new Set(local.map((r) => r.id));
  return [...local, ...found.filter((r) => !ids.has(r.id))];
}

/** The drawer behind the "kept for later" and "Orders" chips on the top band: two tabs, a quick search, one card per bill / order. */
export function BillsAndOrdersSheet({
  activeTab,
  onTabChange,
  parked,
  orders,
  sym,
  canCredit,
  onClose,
  onResumeParked,
  onRemoveParked,
  onPayParked,
  onQuickCashParked,
  onCreditParked,
  onSettleOrder,
  onQuickCashOrder,
  onCreditOrder,
  onCancelOrder,
  onDeliverOrder,
  onSearchOrders,
  onSearchParked,
  cfg,
  orderCan,
  onReadyOrder,
  onWeighOrder,
  onEditOrder,
}: {
  /** change an open order in the cart (sales_order.update); absent = not allowed */
  onEditOrder?: (o: Pending[number]) => void;
  /** Settings › POS settings, and what this cashier may do with an order */
  cfg: PosOrders;
  orderCan: OrderCan;
  onReadyOrder: (o: Pending[number]) => void;
  onWeighOrder: (o: Pending[number]) => void;
  activeTab: "parked" | "orders";
  onTabChange: (tab: "parked" | "orders") => void;
  parked: Parked;
  orders: Pending;
  sym: string;
  canCredit: boolean;
  onClose: () => void;
  onResumeParked: (id: number) => void;
  onRemoveParked: (id: number) => void;
  onPayParked: (p: Parked[number]) => void;
  onQuickCashParked: (p: Parked[number]) => void;
  onCreditParked: (p: Parked[number]) => void;
  onSettleOrder: (o: Pending[number]) => void;
  onQuickCashOrder: (o: Pending[number]) => void;
  onCreditOrder: (o: Pending[number]) => void;
  onCancelOrder: (o: Pending[number]) => void;
  onDeliverOrder: (o: Pending[number]) => void;
  /** asks the server for open orders matching a search, past the ones loaded */
  onSearchOrders?: (q: string) => Promise<Pending>;
  /** the same for bills kept for later */
  onSearchParked?: (q: string) => Promise<Parked>;
}) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  // the panel loads the most urgent open orders; past that it says how many more there are (sales-orders.ts pendingOrders)
  const openTotal = Math.max(orders[0]?.openTotal ?? 0, orders.length);
  const left = openTotal - orders.length;

  const parkedTotal = Math.max(parked[0]?.total ?? 0, parked.length);
  const parkedLeft = parkedTotal - parked.length;
  const parkedFind = useServerFind(q, parkedLeft > 0, onSearchParked);
  const filteredParked = useMemo(() => {
    if (!q) return parked;
    return withFound(parked.filter((p) => {
      const name = (p.customer ?? "").toLowerCase();
      const idStr = String(p.id);
      const items = (p.itemsSummary ?? "").toLowerCase();
      return name.includes(q) || idStr.includes(q) || items.includes(q);
    }), parkedFind.rows);
  }, [parked, q, parkedFind.rows]);

  const ordersFind = useServerFind(q, left > 0, onSearchOrders);
  const lookingUp = ordersFind.looking;
  const filteredOrders = useMemo(() => {
    if (!q) return orders;
    const local = orders.filter((o) => {
      const name = (o.customer ?? "").toLowerCase();
      const mob = (o.mobile ?? "").toLowerCase();
      const token = (o.tokenNo ?? "").toLowerCase();
      const doc = (o.docNo ?? "").toLowerCase();
      const idStr = String(o.id);
      const items = (o.itemsSummary ?? "").toLowerCase();
      return (
        name.includes(q) ||
        mob.includes(q) ||
        token.includes(q) ||
        doc.includes(q) ||
        idStr.includes(q) ||
        items.includes(q)
      );
    });
    return withFound(local, ordersFind.rows);
  }, [orders, q, ordersFind.rows]);

  const tab = (key: "parked" | "orders", label: string, n: number) => (
    <button
      type="button"
      onClick={() => onTabChange(key)}
      className={`flex h-8 items-center gap-2 rounded-md px-3 text-[14px] font-semibold ${activeTab === key ? "bg-brand text-white" : "text-ink-soft hover:text-ink"}`}
    >
      {label}
      <span className={`rounded-full px-1.5 text-[12px] font-bold tabular-nums leading-[18px] ${activeTab === key ? "bg-white/20 text-white" : "bg-line-soft text-ink-soft"}`}>{n}</span>
    </button>
  );
  const card = "rounded-[10px] border border-line bg-white p-3.5";
  const head = "flex items-start justify-between gap-3 border-b border-line-soft pb-2.5";
  const meta = "flex items-center gap-1.5 text-[13px] text-ink-soft";
  const chips = (summary: string | null | undefined) => {
    const items = summary ? summary.split(", ") : [];
    return items.length > 0 ? (
      <div className="my-2.5 flex flex-wrap gap-1.5">
        {items.map((item, idx) => (
          <span key={idx} className="inline-flex items-center rounded-md bg-zebra px-2 py-0.5 text-[12.5px] font-medium text-ink">{item}</span>
        ))}
      </div>
    ) : null;
  };
  // One line: a cashier reads this row left to right, and wrapped buttons jump under the thumb. Too narrow to fit scrolls sideways.
  const actions = "mt-2.5 flex flex-nowrap items-center justify-end gap-2 overflow-x-auto border-t border-line-soft pt-2.5";
  const sm = "shrink-0 !px-3 !text-[13.5px]";

  return (
    <Sheet
      title={activeTab === "parked" ? `Kept for later (${parkedTotal})` : `Orders (${openTotal})`}
      onClose={onClose}
      width="w-[640px]"
    >
      <div className="mb-3 flex items-center justify-between gap-2 border-b border-line pb-3">
        <div className="inline-flex h-[38px] items-center rounded-lg border border-line bg-white p-[3px]">
          {tab("parked", "Kept for later", parkedTotal)}
          {tab("orders", "Orders", openTotal)}
        </div>
        <div className="relative max-w-[220px] flex-1">
          <input
            type="text"
            placeholder="Name, token or item"
            aria-label="Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-[38px] w-full rounded-lg border border-line bg-white px-3 pr-8 text-[14px] text-ink placeholder:text-[#8a97ad] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
          />
          {search && (
            <button type="button" onClick={() => setSearch("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-[13px] text-ink-soft hover:text-ink">
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: bills kept for later */}
      {activeTab === "parked" && (
        <>
          {filteredParked.length === 0 ? (
            <div className="py-12 text-center text-ink-soft">
              <div className="mb-1 text-[17px] font-semibold text-ink">{search ? (parkedFind.looking ? "Searching all kept bills…" : "Nothing matches") : "Nothing kept for later"}</div>
              <p className="text-[14px]">
                {search
                  ? "Try another name or item."
                  : "When a customer needs a moment, tap “Keep for later”: the cart is saved here and you can serve the next person."}
              </p>
            </div>
          ) : (
            <div className="max-h-[68vh] space-y-3 overflow-y-auto pr-1">
              {parkedFind.looking && <p className="text-[13px] text-ink-soft">Searching all kept bills…</p>}
              {filteredParked.map((p) => {
                const timeStr = p.createdAt
                  ? new Date(p.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: displayTimeZone() })
                  : "";
                return (
                  <div key={p.id} className={`${card} hover:border-accent`}>
                    <div className={head}>
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-line-soft bg-zebra text-[12.5px] font-semibold text-brand">
                          {p.customer ? p.customer[0] : <Icon name="user" className="h-4 w-4 text-ink-soft" />}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[15px] font-semibold text-ink">{p.customer ?? "Walk-in customer"}</div>
                          <div className={meta}>
                            <span className="tabular-nums">#{p.id}</span>
                            {timeStr && <><span>·</span><span>{timeStr}</span></>}
                            <span>·</span>
                            <span>{p.lines} {p.lines === 1 ? "item" : "items"}</span>
                            {p.subType !== "pos" && p.source !== "pos" && <><span>·</span><span>from the Table screen</span></>}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 text-right">
                        <div className="text-[18px] font-semibold tabular-nums text-ink">{fmt(p.grandTotal, sym)}</div>
                        <Badge tone="neutral">Kept</Badge>
                      </div>
                    </div>

                    {chips(p.itemsSummary)}

                    <div className={actions}>
                      <Button variant="secondary" className={`${sm} !text-stop`} onClick={() => onRemoveParked(p.id)}>
                        Remove
                      </Button>
                      <Link
                        href={`/sales/${p.id}/edit`}
                        className="inline-flex h-[38px] shrink-0 items-center justify-center rounded-lg border border-line bg-white px-3 text-[13.5px] font-semibold text-ink hover:bg-zebra"
                        title="Open this bill in the detailed bill screen"
                      >
                        Open in Table
                      </Link>
                      <Button variant="secondary" className={sm} onClick={() => onResumeParked(p.id)}>
                        Back to cart
                      </Button>
                      <Button type="button" variant="secondary" className={sm} onClick={() => onQuickCashParked(p)} title="Take the full amount in cash now">
                        Cash
                      </Button>
                      {canCredit && (
                        <Button
                          type="button"
                          variant="secondary"
                          className={sm}
                          onClick={() => onCreditParked(p)}
                          title={p.customer ? `Bill on credit to ${p.customer}` : "Bill on credit (needs a customer)"}
                        >
                          Credit
                        </Button>
                      )}
                      <Button variant="money" className={sm} onClick={() => onPayParked(p)}>
                        Pay {fmt(p.grandTotal, sym)}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {parkedLeft > 0 && !q && (
            <p className="mt-3 border-t border-line-soft pt-2.5 text-[13.5px] text-ink-soft">
              Showing the newest {parked.length} of {parkedTotal} kept bills. Search to find an older one.
            </p>
          )}
        </>
      )}

      {/* Tab 2: orders at the station or waiting to be handed over */}
      {activeTab === "orders" && (
        <>
          <NewOrdersNotice />
          {filteredOrders.length === 0 ? (
            <div className="py-12 text-center text-ink-soft">
              <div className="mb-1 text-[17px] font-semibold text-ink">{search ? (lookingUp ? "Searching all open orders…" : "Nothing matches") : "No orders waiting"}</div>
              <p className="text-[14px]">
                {search
                  ? "Try another name, token or item."
                  : "Orders sent to the station show up here until they are paid and handed over."}
              </p>
            </div>
          ) : (
            <div className="max-h-[68vh] space-y-3 overflow-y-auto pr-1">
              {lookingUp && <p className="text-[13px] text-ink-soft">Searching all open orders…</p>}
              {filteredOrders.map((o) => {
                const { state, middle, pay, complete } = orderButtons(o, cfg, orderCan), look = ORDER_LOOK[state];
                const timeStr = o.createdAt
                  ? new Date(o.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: displayTimeZone() })
                  : "";
                const grand = Number(o.grandTotal ?? 0);
                const paid = Number(o.paidTotal ?? 0);
                const due = Math.max(0, grand - paid);

                return (
                  <div key={o.id} className={`rounded-[10px] border-2 p-3.5 ${look.card}`}>
                    <div className={head}>
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className={`flex h-8 shrink-0 items-center justify-center rounded-lg px-2 text-[14px] font-bold tabular-nums ${look.pill}`}>
                          {o.tokenNo ? `#${o.tokenNo}` : `Order ${o.id}`}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 truncate text-[15px] font-semibold text-ink">
                            <span>{o.customer ?? "Walk-in customer"}</span>
                            {o.online && <OnlineTag table={o.table} />}
                            {o.mobile && <span className="text-[13px] font-normal text-ink-soft"><PhoneText value={o.mobile} /></span>}
                          </div>
                          <div className={meta}>
                            {o.docNo && <span className="tabular-nums">{o.docNo}</span>}
                            {timeStr && <><span>·</span><span>{timeStr}</span></>}
                            <span>·</span>
                            <span>{o.lines} {o.lines === 1 ? "item" : "items"}</span>
                            {o.orderType && <><span>·</span><span className="capitalize">{o.orderType.replace("_", " ")}</span></>}
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-[18px] font-semibold tabular-nums text-ink">{fmt(o.grandTotal, sym)}</div>
                        <div className="mt-0.5 flex items-center justify-end gap-1.5">
                          {paid > 0 && due > 0 && <Badge tone="amber">Due {fmt(due, sym)}</Badge>}
                          <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${look.pill}`}>{look.label.charAt(0) + look.label.slice(1).toLowerCase()}</span>
                        </div>
                      </div>
                    </div>

                    {chips(o.itemsSummary)}

                    <div className={actions}>
                      <Button variant="secondary" className={`${sm} !text-stop`} onClick={() => onCancelOrder(o)}>
                        Cancel
                      </Button>
                      {onEditOrder && canEditOrder(o) && <Button variant="secondary" className={sm} onClick={() => onEditOrder(o)} title="Change the items, quantities, discounts or customer">Edit</Button>}
                      {pay && <>
                        <Button type="button" variant="secondary" className={sm} onClick={() => onQuickCashOrder(o)} title="Take the balance in cash now">Cash</Button>
                        {canCredit && <Button type="button" variant="secondary" className={sm} onClick={() => onCreditOrder(o)} title={o.customer ? `Bill on credit to ${o.customer}` : "Bill on credit (needs a customer)"}>Credit</Button>}
                      </>}
                      {middle === "weigh" && <Button className={sm} onClick={() => onWeighOrder(o)}><Icon name="scale" className="h-[18px] w-[18px]" />Weigh</Button>}
                      {middle === "ready" && <Button className={sm} onClick={() => onReadyOrder(o)}><Icon name="check" className="h-[18px] w-[18px]" />Ready</Button>}
                      {pay && <Button variant="money" className={sm} onClick={() => onSettleOrder(o)}>Pay {fmt(due, sym)}</Button>}
                      {complete && (
                        <Button variant="money" className={`${sm} !border-transparent !bg-[#1B7F3B] ${COMPLETE_BTN}`} onClick={() => onDeliverOrder(o)} title="Settled: hand it over and take it off the list">
                          <Icon name="check" className="h-[18px] w-[18px]" />Completed
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {left > 0 && (
            <p className="mt-3 border-t border-line-soft pt-2.5 text-[13.5px] text-ink-soft">
              Showing {orders.length} of {openTotal} open orders — ready and promised ones first.{" "}
              <Link href="/sales/orders" className="font-medium text-accent hover:underline">The other {left} are on the Orders list</Link>.
            </p>
          )}
        </>
      )}
    </Sheet>
  );
}
