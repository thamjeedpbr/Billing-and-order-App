"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Badge, Button } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { isBilled } from "@/lib/orders";
import { Sheet } from "./Sheet";
import type { Parked, Pending } from "./types";

export function BillsAndOrdersSheet({
  activeTab,
  onTabChange,
  parked,
  orders,
  sym,
  canCredit,
  onClose,
  onResumeParked,
  onDiscardParked,
  onPayParked,
  onQuickCashParked,
  onCreditParked,
  onSettleOrder,
  onQuickCashOrder,
  onCreditOrder,
  onCancelOrder,
  onDeliverOrder,
}: {
  activeTab: "parked" | "orders";
  onTabChange: (tab: "parked" | "orders") => void;
  parked: Parked;
  orders: Pending;
  sym: string;
  canCredit: boolean;
  onClose: () => void;
  onResumeParked: (id: number) => void;
  onDiscardParked: (id: number) => void;
  onPayParked: (p: Parked[number]) => void;
  onQuickCashParked: (p: Parked[number]) => void;
  onCreditParked: (p: Parked[number]) => void;
  onSettleOrder: (o: Pending[number]) => void;
  onQuickCashOrder: (o: Pending[number]) => void;
  onCreditOrder: (o: Pending[number]) => void;
  onCancelOrder: (o: Pending[number]) => void;
  onDeliverOrder: (o: Pending[number]) => void;
}) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();

  const filteredParked = useMemo(() => {
    if (!q) return parked;
    return parked.filter((p) => {
      const name = (p.customer ?? "").toLowerCase();
      const idStr = String(p.id);
      const items = (p.itemsSummary ?? "").toLowerCase();
      return name.includes(q) || idStr.includes(q) || items.includes(q);
    });
  }, [parked, q]);

  const filteredOrders = useMemo(() => {
    if (!q) return orders;
    return orders.filter((o) => {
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
  }, [orders, q]);

  return (
    <Sheet
      title={activeTab === "parked" ? `Parked Bills (${parked.length})` : `Kitchen Orders (${orders.length})`}
      onClose={onClose}
      width="w-[620px]"
    >
      {/* Top Segmented Tabs & Search */}
      <div className="flex items-center justify-between gap-2 border-b border-line pb-3 mb-3">
        <div className="flex items-center rounded-lg bg-zinc-100 p-1">
          <button
            type="button"
            onClick={() => onTabChange("parked")}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "parked"
                ? "bg-white text-ink shadow-sm"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            <span>Parked Bills</span>
            <span
              className={`inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                activeTab === "parked" ? "bg-amber-100 text-amber-900" : "bg-zinc-200 text-zinc-600"
              }`}
            >
              {parked.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange("orders")}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "orders"
                ? "bg-white text-ink shadow-sm"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            <span>Kitchen &amp; Orders</span>
            <span
              className={`inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                activeTab === "orders" ? "bg-brand-soft text-brand-2" : "bg-zinc-200 text-zinc-600"
              }`}
            >
              {orders.length}
            </span>
          </button>
        </div>

        {/* Quick Search */}
        <div className="relative flex-1 max-w-[200px]">
          <input
            type="text"
            placeholder="Search..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-md border border-line bg-white px-2.5 py-1 text-xs text-ink placeholder:text-ink-soft/60 focus:border-brand focus:outline-none"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-soft hover:text-ink"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Parked Bills */}
      {activeTab === "parked" && (
        <>
          {filteredParked.length === 0 ? (
            <div className="py-12 text-center text-ink-soft">
              <div className="mb-2 text-xl font-bold text-ink">
                {search ? "No matching parked bills" : "No parked bills"}
              </div>
              <p className="text-[13px]">
                {search
                  ? "Try adjusting your search keywords."
                  : "When a customer needs time, click \u201cPark\u201d to save their cart and serve the next person."}
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[68vh] overflow-y-auto pr-1">
              {filteredParked.map((p) => {
                const items = p.itemsSummary ? p.itemsSummary.split(", ") : [];
                const timeStr = p.createdAt
                  ? new Date(p.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                  : "";
                return (
                  <div
                    key={p.id}
                    className="rounded-lg border border-line bg-white p-3.5 shadow-sm transition hover:border-brand hover:shadow-md"
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-line-soft pb-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-soft text-[12px] font-bold text-brand-2">
                            {(p.customer ?? "W")[0]}
                          </span>
                          <div>
                            <div className="font-semibold text-[14px] text-ink truncate">
                              {p.customer ?? "Walk-in customer"}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-ink-soft">
                              <span className="font-mono font-medium">#{p.id}</span>
                              {timeStr && (
                                <>
                                  <span>·</span>
                                  <span>{timeStr}</span>
                                </>
                              )}
                              <span>·</span>
                              <span className="font-medium text-ink">
                                {p.lines} {p.lines === 1 ? "item" : "items"}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="text-right flex flex-col items-end gap-1">
                        <div className="text-[18px] font-bold tabular-nums text-brand-2">
                          {fmt(p.grandTotal, sym)}
                        </div>
                        <div className="flex items-center gap-1">
                          <Badge tone="amber">Parked</Badge>
                          <Badge tone={p.subType === "pos" || p.source === "pos" ? "blue" : "neutral"}>
                            {p.subType === "pos" || p.source === "pos" ? "🖥️ POS" : "📄 Table"}
                          </Badge>
                        </div>
                      </div>
                    </div>

                    {/* Items list preview as badges */}
                    {items.length > 0 && (
                      <div className="my-2.5 flex flex-wrap gap-1.5">
                        {items.map((item, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-[11.5px] font-medium text-zinc-800"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* One line: a cashier reads this row left to right, and wrapped buttons jump under the thumb.
                        Too narrow to fit scrolls sideways rather than reflowing. */}
                    <div className="mt-2.5 flex flex-nowrap items-center justify-end gap-2 overflow-x-auto pt-2 border-t border-line-soft">
                      <Button
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] text-red-600 hover:bg-red-50 hover:text-red-700"
                        onClick={() => onDiscardParked(p.id)}
                      >
                        Discard
                      </Button>
                      <Button
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] px-2.5"
                        onClick={() => onResumeParked(p.id)}
                      >
                        Resume in POS
                      </Button>
                      <Link
                        href={`/sales/${p.id}/edit`}
                        className="!h-8 shrink-0 !text-[12px] px-2.5 inline-flex items-center justify-center rounded-md border border-line bg-white hover:bg-zinc-50 text-ink font-medium transition"
                        title="Open this parked bill in the detailed bill screen"
                      >
                        📄 Edit in Table
                      </Link>
                      <Button
                        type="button"
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                        onClick={() => onQuickCashParked(p)}
                      >
                        Quick Cash
                      </Button>
                      {canCredit && (
                        <Button
                          type="button"
                          variant="secondary"
                          className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-amber-300 text-amber-900 hover:bg-amber-50"
                          onClick={() => onCreditParked(p)}
                          title={p.customer ? `Mark as credit to ${p.customer}` : "Mark as credit (requires customer)"}
                        >
                          Credit
                        </Button>
                      )}
                      <Button
                        variant="money"
                        className="!h-8 shrink-0 !text-[12.5px] px-3 font-semibold"
                        onClick={() => onPayParked(p)}
                      >
                        Pay {fmt(p.grandTotal, sym)}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Tab 2: Kitchen & Orders */}
      {activeTab === "orders" && (
        <>
          {filteredOrders.length === 0 ? (
            <div className="py-12 text-center text-ink-soft">
              <div className="mb-2 text-xl font-bold text-ink">
                {search ? "No matching orders" : "No active kitchen orders"}
              </div>
              <p className="text-[13px]">
                {search
                  ? "Try adjusting your search keywords."
                  : "Confirmed orders sent to the kitchen will show up here for live tracking and settlement."}
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[68vh] overflow-y-auto pr-1">
              {filteredOrders.map((o) => {
                const isReady = o.status === "ready" || o.kitchenStatus === "ready";
                const isCooking = o.kitchenStatus === "preparing";
                const items = o.itemsSummary ? o.itemsSummary.split(", ") : [];
                const timeStr = o.createdAt
                  ? new Date(o.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                  : "";
                const grand = Number(o.grandTotal ?? 0);
                const paid = Number(o.paidTotal ?? 0);
                const due = Math.max(0, grand - paid);
                const settled = isBilled(o.type, o.status) || due <= 0.005;

                return (
                  <div
                    key={o.id}
                    className={`rounded-lg border p-3.5 shadow-sm transition hover:shadow-md ${
                      isReady
                        ? "border-emerald-300 bg-emerald-50/20"
                        : "border-line bg-white hover:border-brand"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-line-soft pb-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`flex h-8 items-center justify-center rounded-lg px-2 text-[13px] font-black tracking-tight ${
                              isReady
                                ? "bg-emerald-600 text-white"
                                : "bg-brand text-white"
                            }`}
                          >
                            {o.tokenNo ? `#${o.tokenNo}` : `Order ${o.id}`}
                          </span>
                          <div>
                            <div className="font-semibold text-[14px] text-ink truncate flex items-center gap-1.5">
                              <span>{o.customer ?? "Walk-in customer"}</span>
                              {o.mobile && (
                                <span className="text-[11px] font-normal text-ink-soft">
                                  ({o.mobile})
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-ink-soft">
                              {o.docNo && <span className="font-mono">{o.docNo}</span>}
                              {timeStr && (
                                <>
                                  <span>·</span>
                                  <span>{timeStr}</span>
                                </>
                              )}
                              <span>·</span>
                              <span className="font-medium text-ink">
                                {o.lines} {o.lines === 1 ? "item" : "items"}
                              </span>
                              {o.orderType && (
                                <>
                                  <span>·</span>
                                  <span className="capitalize font-medium text-brand-2">
                                    {o.orderType.replace("_", " ")}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-[18px] font-bold tabular-nums text-brand-2">
                          {fmt(o.grandTotal, sym)}
                        </div>
                        <div className="flex items-center justify-end gap-1.5 mt-0.5">
                          {paid > 0 && due > 0 && (
                            <span className="text-[10.5px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">
                              Due: {fmt(due, sym)}
                            </span>
                          )}
                          {due <= 0.005 && paid > 0 && (
                            <span className="text-[10.5px] font-bold text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded">
                              ✓ Paid
                            </span>
                          )}
                          <Badge tone={isReady ? "green" : isCooking ? "amber" : "blue"}>
                            {isReady ? "Ready" : isCooking ? "Cooking" : "In Kitchen"}
                          </Badge>
                        </div>
                      </div>
                    </div>

                    {/* Items chips preview */}
                    {items.length > 0 && (
                      <div className="my-2.5 flex flex-wrap gap-1.5">
                        {items.map((item, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-[11.5px] font-medium text-zinc-800"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* One line: a cashier reads this row left to right, and wrapped buttons jump under the thumb.
                        Too narrow to fit scrolls sideways rather than reflowing. */}
                    <div className="mt-2.5 flex flex-nowrap items-center justify-end gap-2 overflow-x-auto pt-2 border-t border-line-soft">
                      <Button
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] text-red-600 hover:bg-red-50 hover:text-red-700"
                        onClick={() => onCancelOrder(o)}
                      >
                        Cancel
                      </Button>
                      {settled ? (
                        <Button
                          variant="money"
                          className="!h-8 shrink-0 !text-[12.5px] px-4 font-bold bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm flex items-center gap-1.5"
                          onClick={() => onDeliverOrder(o)}
                          title="Order is already paid in full. Handover and complete order."
                        >
                          <span className="text-base leading-none">✓</span>
                          <span>Deliver now</span>
                        </Button>
                      ) : (
                        <>
                          <Button
                            type="button"
                            variant="secondary"
                            className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                            onClick={() => onQuickCashOrder(o)}
                          >
                            Quick Cash
                          </Button>
                          {canCredit && (
                            <Button
                              type="button"
                              variant="secondary"
                              className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-amber-300 text-amber-900 hover:bg-amber-50"
                              onClick={() => onCreditOrder(o)}
                              title={o.customer ? `Mark as credit to ${o.customer}` : "Mark as credit (requires customer)"}
                            >
                              Credit
                            </Button>
                          )}
                          <Button
                            variant="money"
                            className="!h-8 shrink-0 !text-[12.5px] px-3 font-semibold"
                            onClick={() => onSettleOrder(o)}
                          >
                            {isReady ? "Collect & Settle" : "Collect & Bill"} ({fmt(due, sym)})
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}

