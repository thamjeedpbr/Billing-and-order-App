"use client";
import { Badge } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import { lineMath } from "./types";
import type { Item, Line } from "./types";
import { displayTimeZone } from "@/lib/format";
import { SaleBatchPick } from "@/components/inventory/SaleBatchPick";

/** The cart of the Classic POS: name + rate (editable with `pos.edit_price`), variant chips, a qty stepper, amount, remove. */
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
  highlightVariationId = null,
  batchAt = null,
  onDetails,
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
  /** The line added most recently is tinted so the eye lands on it. */
  highlightVariationId?: number | null;
  /** the bill's location when the cashier may pick the batch (sale.choose_batch) */
  batchAt?: number | null;
  /** Scan to add: a product just made from its barcode offers "+ Add details" (its price, tax…) — null = not one */
  onDetails?: (l: Line) => (() => void) | null;
}) {
  const rate = (l: Line) => `${fmt(l.unitPrice, sym).replace(/\.00$/, "")} per ${l.unit}`;
  return (
      <div className="min-h-0 flex-1 overflow-auto">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-ink-soft">
            <Icon name="pos" className="h-8 w-8 text-line" />
            <p className="text-[14px]">Nothing in the cart yet — tap a product or scan it.</p>
            {pendingCount > 0 && <p className="text-[13px] font-medium text-accent">{pendingCount} {pendingCount === 1 ? "order is" : "orders are"} waiting below.</p>}
          </div>
        ) : (
          <ul>
            {lines.map((l) => {
              const m = lineMath(l);
              const choices = variantChoices(l.variationId);
              const hi = l.variationId === highlightVariationId;
              const step = l.soldByWeight ? 0.5 : 1;
              const min = l.soldByWeight ? 0.1 : 1;
              return (
                <li key={l.key} className={`flex items-center gap-2 border-b border-line-soft px-3 py-1.5 ${hi ? "bg-brand-soft" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[15px] font-semibold leading-tight">
                      <span className="line-clamp-2">{l.name}</span>
                      {l.requiresProcessing && <Badge tone="blue">Cutting</Badge>}
                      {(() => { const open = onDetails?.(l); return open && <button type="button" onClick={open} className="shrink-0 rounded border border-brand/40 px-1.5 text-[11.5px] font-medium text-brand hover:bg-brand-soft" title="New product from its barcode — add its price, tax… (optional)">+ Add details</button>; })()}
                    </div>
                    {batchAt && !l.serial && l.variationId > 0 && <div className="-mx-2"><SaleBatchPick variationId={l.variationId} locationId={batchAt} value={l.layerId ? String(l.layerId) : ""} qty={String(l.quantity)} sym={sym} onChange={(v) => setLine(l.key, { layerId: v ? Number(v) : null })} /></div>}
                    {l.serial && <div className="text-[12px] text-ink-soft">IMEI <span className="font-mono">{l.serial}</span>{l.warrantyUntil ? ` · warranty to ${new Date(l.warrantyUntil).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: displayTimeZone() })}` : ""}</div>}
                    {choices.length > 0 && (
                      <div className="my-1 flex flex-wrap gap-1">
                        {choices.map((c) => (
                          <button
                            key={c.variationId}
                            type="button"
                            onClick={() => c.variationId !== l.variationId && switchVariant(l, c)}
                            className={`min-h-[24px] rounded-full px-2.5 text-[12px] font-medium ${c.variationId === l.variationId ? "bg-brand text-white" : "bg-white text-ink-soft ring-1 ring-line hover:bg-brand-soft hover:text-accent-2"}`}
                          >
                            {c.baseVariationId ? c.variation : "Plain"}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-ink-soft">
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
                            className="h-7 w-20 rounded-md border border-accent px-1.5 text-right text-[13px] font-semibold tabular-nums text-ink outline-none ring-[3px] ring-accent/15"
                          />
                          <span>per {l.unit}</span>
                        </span>
                      ) : can.editPrice ? (
                        <button
                          type="button"
                          onClick={() => setPriceEdit({ key: l.key, text: String(l.unitPrice) })}
                          title="Change the rate"
                          className="group inline-flex items-center gap-1 rounded border border-dashed border-transparent px-1 py-px -ml-1 tabular-nums hover:border-line hover:bg-white hover:text-accent"
                        >
                          <span>{rate(l)}</span>
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-3 w-3 opacity-50 group-hover:opacity-100"><path strokeLinecap="round" strokeLinejoin="round" d="m16.9 4.1 3 3L8 19H5v-3L16.9 4.1Z" /></svg>
                        </button>
                      ) : (
                        <span className="tabular-nums">{rate(l)}</span>
                      )}
                      {priceEdit?.key !== l.key && Math.abs(l.unitPrice - listPriceOf(l)) > 0.00005 && (
                        <span className="inline-flex items-center gap-1">
                          <s className="tabular-nums">{fmt(listPriceOf(l), sym)}</s>
                          <Badge tone="amber">rate changed</Badge>
                        </span>
                      )}
                      {l.discountValue > 0 && <span>· −{l.discountValue}{l.discountType === "percentage" ? "%" : ""}</span>}
                      {l.taxRate ? <span>· GST {l.taxRate}%</span> : null}
                    </div>
                  </div>
                  <span className="inline-flex h-[34px] shrink-0 items-stretch rounded-lg border border-line bg-white">
                    <button
                      type="button"
                      aria-label="Less"
                      onClick={() => setLine(l.key, { qtyText: undefined, quantity: Math.max(min, +(l.quantity - step).toFixed(3)) })}
                      className="grid w-[34px] place-items-center rounded-l-[7px] text-[20px] leading-none text-ink-soft hover:bg-zebra hover:text-ink"
                    >
                      −
                    </button>
                    <span className="flex min-w-[58px] items-baseline justify-center gap-0.5 px-0.5">
                      <input
                        value={l.qtyText ?? l.quantity}
                        onChange={(e) => { const t = e.target.value.replace(/[^0-9.]/g, ""); const num = Number(t); setLine(l.key, { qtyText: t, quantity: t === "" || Number.isNaN(num) ? 0 : num }); }}
                        onBlur={() => setLine(l.key, { qtyText: undefined, quantity: l.quantity || min })}
                        onFocus={(e) => e.target.select()}
                        readOnly={!!l.serial}
                        inputMode="decimal"
                        aria-label={`Quantity of ${l.name}`}
                        className="h-full w-[42px] bg-transparent text-center text-[15px] font-semibold tabular-nums text-ink outline-none"
                      />
                      <small className="text-[12px] text-ink-soft">{l.unit}</small>
                    </span>
                    <button
                      type="button"
                      aria-label="More"
                      disabled={!!l.serial}
                      title={l.serial ? "One phone per line — scan the next IMEI" : undefined}
                      onClick={() => setLine(l.key, { qtyText: undefined, quantity: +(l.quantity + step).toFixed(3) })}
                      className="grid w-[34px] place-items-center rounded-r-[7px] text-[20px] leading-none text-ink-soft hover:bg-zebra hover:text-ink"
                    >
                      +
                    </button>
                  </span>
                  <div className="w-[74px] shrink-0 text-right text-[15px] font-semibold tabular-nums">{fmt(m.total, sym)}</div>
                  <button type="button" onClick={() => onRemove(l.key)} aria-label={`Remove ${l.name}`} title="Remove" className="-mr-1 grid h-[34px] w-7 shrink-0 place-items-center rounded-md text-[14px] text-ink-soft hover:bg-stop-soft hover:text-stop">
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
  );
}
