"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { Alert, Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { productPriceSheet, saveProductPrices, type PriceSheet } from "@/lib/services/product-prices";

type Draft = Record<number, { sell: string; prices: Record<string, string> }>;

/**
 * Default price + every price-group price of one product, from the product list's price cell. A single product is one
 * column of fields; a product with variations is a grid (variation × price). Empty group price = the default applies.
 */
export function ProductPricesModal({ productId, name, sym, onClose }: { productId: number; name: string; sym: string; onClose: () => void }) {
  const router = useRouter();
  const [sheet, setSheet] = useState<PriceSheet | null | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyTo, setApplyTo] = useState<number[]>([]); // linked products that get exactly these prices too

  useEffect(() => {
    let live = true;
    productPriceSheet(productId).then((r) => {
      if (!live) return;
      setSheet(r);
      if (r) setDraft(Object.fromEntries(r.variations.map((v) => [v.id, { sell: num(v.sellPriceInc), prices: Object.fromEntries(r.groups.map((g) => [String(g.id), v.prices[String(g.id)] != null ? num(v.prices[String(g.id)]!) : ""])) }])));
    }).catch(() => live && setSheet(null));
    return () => { live = false; };
  }, [productId]);

  const set = (vid: number, key: "sell" | string, value: string) => setDraft((d) => {
    const row = d[vid]!;
    return { ...d, [vid]: key === "sell" ? { ...row, sell: value } : { ...row, prices: { ...row.prices, [key]: value } } };
  });

  const save = async () => {
    if (!sheet) return;
    setSaving(true); setError(null);
    const r = await saveProductPrices({ productId, variations: sheet.variations.map((v) => ({ id: v.id, sellPriceInc: draft[v.id]!.sell || "0", prices: draft[v.id]!.prices })), applyTo: single ? applyTo : [] });
    setSaving(false);
    if (!r.ok) { setError(r.error.message); return; }
    toast(applyTo.length && single ? `Prices saved — also on ${applyTo.length} linked product${applyTo.length === 1 ? "" : "s"}` : "Prices saved"); router.refresh(); onClose();
  };

  const single = sheet ? sheet.variations.length === 1 : true;
  const per = sheet?.product.unit ? ` / ${sheet.product.unit}` : "";
  return (
    <Modal title={<span className="truncate">Prices · {name}</span>} onClose={onClose} width={single ? "w-[440px]" : "w-[760px]"}>
      {sheet === undefined && <div className="flex items-center gap-2 py-8 text-ink-soft"><span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-brand" />Loading prices…</div>}
      {sheet === null && <Alert>Could not load this product&apos;s prices.</Alert>}
      {sheet && (
        <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-3">
          {error && <Alert>{error}</Alert>}
          <p className="text-[12px] text-ink-soft">
            Selling prices{sheet.product.taxRate > 0 ? ` include ${sheet.product.taxRate}% tax` : ""}. Leave a price group empty to use the default price for it.
            {sheet.groups.length === 0 && <> No price groups yet — add them under Products → Price groups.</>}
            {sheet.followers > 0 && <> {sheet.followers} variant{sheet.followers > 1 ? "s" : ""} use the main item&apos;s prices (incl. price groups) and update with it.</>}
          </p>
          {single ? (
            <div className="flex flex-col gap-2">
              {(() => { const v = sheet.variations[0]!; return (<>
                <PriceField label="Default price" hint="Used when the customer has no price group" value={draft[v.id]?.sell ?? ""} onChange={(x) => set(v.id, "sell", x)} sym={sym} per={per} strong autoFocus />
                {sheet.groups.length > 0 && <div className="mt-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Price groups</div>}
                {sheet.groups.map((g) => (
                  <PriceField key={g.id} label={g.name} value={draft[v.id]?.prices[String(g.id)] ?? ""} placeholder={draft[v.id]?.sell || "0"} onChange={(x) => set(v.id, String(g.id), x)} sym={sym} per={per} />
                ))}
              </>); })()}
            </div>
          ) : (
            <div className="overflow-auto rounded-md border border-line">
              <table className="dt">
                <thead><tr><th>Variation</th><th className="num">Default</th>{sheet.groups.map((g) => <th key={g.id} className="num">{g.name}</th>)}</tr></thead>
                <tbody>
                  {sheet.variations.map((v, i) => (
                    <tr key={v.id}>
                      <td><div className="font-medium">{v.name === "DEFAULT" ? "Main item" : v.name}</div><div className="font-mono text-[11px] text-ink-soft">{v.sku}</div></td>
                      <td className="num"><CellInput value={draft[v.id]?.sell ?? ""} onChange={(x) => set(v.id, "sell", x)} strong autoFocus={i === 0} label={`${v.name === "DEFAULT" ? "Main item" : v.name} default price`} /></td>
                      {sheet.groups.map((g) => (
                        <td key={g.id} className="num"><CellInput value={draft[v.id]?.prices[String(g.id)] ?? ""} placeholder={draft[v.id]?.sell || "0"} onChange={(x) => set(v.id, String(g.id), x)} label={`${v.name === "DEFAULT" ? "Main item" : v.name} ${g.name} price`} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {single && sheet.linked.length > 0 && (
            <LinkedPicker sheet={sheet} sym={sym} newPrice={draft[sheet.variations[0]!.id]?.sell ?? ""} applyTo={applyTo} setApplyTo={setApplyTo} />
          )}
          <div className="flex justify-end gap-1.5 border-t border-line-soft pt-3">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save prices"}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Linked products (same stock family) as tick boxes: ticked ones get exactly the prices above. */
function LinkedPicker({ sheet, sym, newPrice, applyTo, setApplyTo }: { sheet: PriceSheet; sym: string; newPrice: string; applyTo: number[]; setApplyTo: (ids: number[]) => void }) {
  const all = sheet.linked.map((l) => l.id);
  const allOn = applyTo.length === all.length;
  const toggle = (id: number) => setApplyTo(applyTo.includes(id) ? applyTo.filter((x) => x !== id) : [...applyTo, id]);
  return (
    <section className="rounded-lg border border-line bg-zebra/60">
      <header className="flex items-center justify-between gap-3 border-b border-line-soft px-3 py-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold">Also apply to linked products</div>
          <div className="text-[11px] text-ink-soft">They share stock with {sheet.linked[0]!.source}. Ticked products get exactly these prices (default and price groups).</div>
        </div>
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[12px] font-medium text-brand">
          <input type="checkbox" checked={allOn} onChange={() => setApplyTo(allOn ? [] : all)} className="h-3.5 w-3.5 accent-[var(--brand)]" />Select all
        </label>
      </header>
      <ul className="max-h-56 divide-y divide-line-soft overflow-y-auto">
        {sheet.linked.map((l) => {
          const on = applyTo.includes(l.id);
          return (
            <li key={l.id}>
              <label className={`flex cursor-pointer items-center gap-3 px-3 py-2 ${on ? "bg-brand-soft/60" : "hover:bg-white"}`}>
                <input type="checkbox" checked={on} onChange={() => toggle(l.id)} className="h-4 w-4 shrink-0 accent-[var(--brand)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{l.name}{l.variationCount > 1 && <span className="font-normal text-ink-soft"> · {l.variationCount} variations</span>}</span>
                  <span className="block text-[11px] text-ink-soft">{l.relation === "source" ? "Stock source" : `Uses ${l.source} stock${Number(l.factor) !== 1 ? ` · ${Number(l.factor)} per 1 sold` : ""}`}</span>
                </span>
                <span className="shrink-0 text-right text-[12px] tabular-nums">
                  <span className={on ? "text-ink-soft line-through" : "font-semibold"}>{sym}{Number(l.price).toFixed(2)}</span>
                  {on && <span className="ml-1.5 font-semibold text-brand-2">→ {sym}{Number(newPrice || 0).toFixed(2)}</span>}
                  {l.unit && <span className="text-ink-soft"> / {l.unit}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const num = (v: string) => { const n = Number(v); return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : ""; };

function PriceField({ label, hint, value, placeholder, onChange, sym, per, strong, autoFocus }: { label: string; hint?: string; value: string; placeholder?: string; onChange: (v: string) => void; sym: string; per: string; strong?: boolean; autoFocus?: boolean }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-md px-1 py-1 hover:bg-zebra">
      <span className="min-w-0"><span className={`block text-[13px] ${strong ? "font-semibold" : "font-medium"}`}>{label}</span>{hint && <span className="block text-[11px] text-ink-soft">{hint}</span>}</span>
      <span className="flex shrink-0 items-center gap-1">
        <span className="text-ink-soft">{sym}</span>
        <input type="number" inputMode="decimal" step="any" min={0} value={value} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)}
          className={`h-8 w-28 rounded-md border border-line px-2 text-right tabular-nums !outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 ${strong ? "font-semibold" : ""} placeholder:text-ink-soft/50`} />
        <span className="w-10 text-[11.5px] text-ink-soft">{per}</span>
      </span>
    </label>
  );
}

function CellInput({ value, placeholder, onChange, strong, autoFocus, label }: { value: string; placeholder?: string; onChange: (v: string) => void; strong?: boolean; autoFocus?: boolean; label: string }) {
  return <input type="number" inputMode="decimal" step="any" min={0} value={value} placeholder={placeholder} autoFocus={autoFocus} aria-label={label} onChange={(e) => onChange(e.target.value)}
    className={`h-7 w-24 rounded border border-line px-1.5 text-right tabular-nums !outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 ${strong ? "font-semibold" : ""} placeholder:text-ink-soft/50`} />;
}
