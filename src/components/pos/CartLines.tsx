"use client";
import { Badge } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import { lineMath } from "./types";
import type { Item, Line } from "./types";

/** The cart table of the Classic POS: name, variant chips, rate (editable with `pos.edit_price`), qty ±, amount, remove. */
export function CartLines({
  lines,
  pendingCount,
  sym,
  can,
  priceEdit,
  setPriceEdit,
  commitPrice,
  setLine,
  onRemove,
  variantChoices,
  switchVariant,
  listPriceOf,
}: {
  lines: Line[];
  /** Pending kitchen orders (shown as a hint on the empty cart). */
  pendingCount: number;
  sym: string;
  can: { editPrice: boolean };
  priceEdit: { key: string; text: string } | null;
  setPriceEdit: (p: { key: string; text: string } | null) => void;
  commitPrice: () => void;
  setLine: (key: string, patch: Partial<Line>) => void;
  onRemove: (key: string) => void;
  variantChoices: (variationId: number) => Item[];
  switchVariant: (l: Line, to: Item) => void;
  listPriceOf: (l: Line) => number;
}) {
  return (
      <div className="min-h-0 flex-1 overflow-auto">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-ink-soft p-4 text-center">
            <Icon name="pos" className="h-8 w-8 text-line" />
            <p className="text-[13px]">Cart is empty — tap a product or scan.</p>
            {pendingCount > 0 && <p className="text-[12px] font-medium text-brand">{pendingCount} pending kitchen order(s) below.</p>}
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
                      {(() => {
                        const choices = variantChoices(l.variationId);
                        if (!choices.length) return null;
                        return (
                          <div className="my-1 flex flex-wrap gap-1.5">
                            {choices.map((c) => (
                              <button
                                key={c.variationId}
                                type="button"
                                onClick={() => c.variationId !== l.variationId && switchVariant(l, c)}
                                className={`min-h-[24px] rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${c.variationId === l.variationId ? "bg-brand text-white" : "bg-zebra text-ink-soft hover:bg-brand-soft hover:text-brand"}`}
                              >
                                {c.baseVariationId ? c.variation : "Plain"}
                              </button>
                            ))}
                          </div>
                        );
                      })()}
                      <div className="flex flex-wrap items-center gap-x-1 text-[11px] text-ink-soft">
                        {priceEdit?.key === l.key ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-ink">{sym}</span>
                            <input
                              autoFocus
                              value={priceEdit.text}
                              onChange={(e) => setPriceEdit({ key: l.key, text: e.target.value.replace(/[^0-9.]/g, "") })}
                              onFocus={(e) => e.target.select()}
                              onBlur={commitPrice}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitPrice(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPriceEdit(null); } }}
                              inputMode="decimal"
                              aria-label={`Rate for ${l.name}`}
                              className="h-6 w-20 rounded border border-brand px-1.5 text-right text-[12px] font-semibold tabular-nums text-ink outline-none ring-2 ring-brand/20"
                            />
                            <span>/{l.unit}</span>
                          </span>
                        ) : can.editPrice ? (
                          <button
                            type="button"
                            onClick={() => setPriceEdit({ key: l.key, text: String(l.unitPrice) })}
                            title="Change rate"
                            className="group inline-flex items-center gap-1 rounded border border-dashed border-line px-1 py-px hover:border-brand hover:bg-sel hover:text-brand"
                          >
                            <span className="tabular-nums">{fmt(l.unitPrice, sym)}/{l.unit}</span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-3 w-3 opacity-60 group-hover:opacity-100"><path strokeLinecap="round" strokeLinejoin="round" d="m16.9 4.1 3 3L8 19H5v-3L16.9 4.1Z" /></svg>
                          </button>
                        ) : (
                          <span>{fmt(l.unitPrice, sym)}/{l.unit}</span>
                        )}
                        {priceEdit?.key !== l.key && Math.abs(l.unitPrice - listPriceOf(l)) > 0.00005 && (
                          <span className="inline-flex items-center gap-1">
                            <s className="tabular-nums">{fmt(listPriceOf(l), sym)}</s>
                            <Badge tone="amber">rate changed</Badge>
                          </span>
                        )}
                        {l.discountValue > 0 && ` · −${l.discountValue}${l.discountType === "percentage" ? "%" : ""}`}
                        {l.taxRate ? ` · GST ${l.taxRate}%` : ""}
                      </div>
                    </td>
                    <td className="w-32 !py-1.5">
                      <div className="flex items-center gap-1">
                        <button onClick={() => setLine(l.key, { qtyText: undefined, quantity: Math.max(l.soldByWeight ? 0.1 : 1, +(l.quantity - (l.soldByWeight ? 0.5 : 1)).toFixed(3)) })} className="h-7 w-7 rounded-md border border-line hover:bg-zebra">
                          −
                        </button>
                        <input
                          value={l.qtyText ?? l.quantity}
                          onChange={(e) => { const t = e.target.value.replace(/[^0-9.]/g, ""); const num = Number(t); setLine(l.key, { qtyText: t, quantity: t === "" || Number.isNaN(num) ? 0 : num }); }}
                          onBlur={() => setLine(l.key, { qtyText: undefined, quantity: l.quantity || (l.soldByWeight ? 0.1 : 1) })}
                          onFocus={(e) => e.target.select()}
                          inputMode="decimal"
                          className="h-7 w-14 rounded-md border border-line text-center text-[13px] font-semibold tabular-nums"
                        />
                        <button onClick={() => setLine(l.key, { qtyText: undefined, quantity: +(l.quantity + (l.soldByWeight ? 0.5 : 1)).toFixed(3) })} className="h-7 w-7 rounded-md border border-line hover:bg-zebra">
                          +
                        </button>
                      </div>
                    </td>
                    <td className="w-24 !py-1.5 text-right font-semibold tabular-nums">{fmt(m.total, sym)}</td>
                    <td className="w-8 !px-1 !py-1.5 text-center">
                      <button onClick={() => onRemove(l.key)} className="rounded px-1 text-ink-soft hover:bg-red-50 hover:text-red-700">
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
  );
}
