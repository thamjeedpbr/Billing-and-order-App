"use client";
import { useEffect, useRef, useState } from "react";
import { scanLineAction, searchVariationsAction } from "@/lib/services/purchases";
import { Kbd } from "@/components/ui";
import { CameraScan } from "@/components/shared/CameraScan";
import { qty } from "@/lib/format";

export type PickedVariation = Awaited<ReturnType<typeof searchVariationsAction>>[number];

/**
 * Search-as-you-type product line picker: type name / SKU / scan barcode → Enter adds the highlighted item.
 * A scan (a scanner's Enter on a code, or the camera button) goes through `scanLineAction` first — the POS order: exact
 * barcode, exact SKU, weighing-scale label (its weight becomes the quantity), IMEI — then falls back to the name search.
 */
export function ProductPicker({
  onPick,
  onAddCustom,
  autoFocus,
  placeholder = "Search product by name, SKU or scan barcode…",
  priceKind = "purchase",
}: {
  /** `quantity`: set when a weighing-scale label was scanned (its weight); else the caller's default */
  onPick: (v: PickedVariation, quantity?: string) => void;
  onAddCustom?: (name: string) => void;
  autoFocus?: boolean;
  placeholder?: string;
  priceKind?: "purchase" | "sale";
}) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PickedVariation[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const id = ++seq.current;
    const t = setTimeout(
      async () => {
        if (!q.trim()) {
          setRows([]);
          setLoading(false);
          return;
        }
        setLoading(true);
        const r = await searchVariationsAction(q);
        if (id === seq.current) {
          // a variant that sells from its core item's stock is a sale-only choice: stock is bought / counted on the core
          setRows(priceKind === "sale" ? r : r.filter((x) => !x.baseVariationId || x.ownStock));
          setHi(0);
          setOpen(true);
          setLoading(false);
        }
      },
      q.trim() ? 180 : 0
    );
    return () => clearTimeout(t);
  }, [q, priceKind]);

  const pick = (v: PickedVariation, quantity?: string) => {
    onPick(v, quantity);
    setQ("");
    setRows([]);
    setOpen(false);
    ref.current?.focus();
  };

  const [note, setNote] = useState<string | null>(null);
  // a code (one word with a digit) is resolved on the server first; a name picks from the list as before
  const scan = async (code: string): Promise<boolean> => {
    const text = code.trim();
    if (!/^\S{3,}$/.test(text) || !/\d/.test(text)) return false;
    const r = await scanLineAction(text, { kind: priceKind }).catch(() => null);
    if (!r) return false;
    if (r.via === "refused") { setNote(r.message); return true; }
    setNote(null);
    pick(r.variation as PickedVariation, r.via === "scale" ? r.quantity : undefined);
    return true;
  };
  const onCamera = async (code: string) => {
    if (await scan(code)) return;
    const found = await searchVariationsAction(code).catch(() => []);
    const first = (priceKind === "sale" ? found : found.filter((x) => !x.baseVariationId || x.ownStock))[0];
    if (first) pick(first); else setNote(`No item has the code ${code}`);
  };

  const handleAddCustom = (name: string) => {
    if (!onAddCustom || !name.trim()) return;
    onAddCustom(name.trim());
    setQ("");
    setRows([]);
    setOpen(false);
    ref.current?.focus();
  };

  return (
    <div className="relative w-full">
      <div className="relative">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"
          />
        </svg>
        <input
          ref={ref}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setNote(null);
            if (!open && e.target.value.trim()) setOpen(true);
          }}
          onFocus={() => (rows.length || q.trim()) && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
          autoFocus={autoFocus}
          placeholder={placeholder}
          data-hotkey="search"
          onKeyDown={(e) => {
            const maxIdx = onAddCustom && q.trim() ? rows.length : rows.length - 1;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHi((h) => Math.min(h + 1, Math.max(0, maxIdx)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setHi((h) => Math.max(h - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              const typed = q;
              void scan(typed).then((done) => {
                if (done) return;
                if (hi < rows.length && rows[hi] && q === typed) pick(rows[hi]!);
                else if (onAddCustom && typed.trim()) handleAddCustom(typed);
              });
            } else if (e.key === "Escape") {
              setOpen(false);
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-24 text-[13px] text-slate-900 placeholder:text-slate-400 shadow-xs transition-colors hover:border-slate-300 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/15"
        />
        <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5 text-[11px] text-slate-400">
          {loading ? (
            <span className="animate-spin text-brand">⟳</span>
          ) : (
            <Kbd>F3</Kbd>
          )}
          <CameraScan label="" title="Scan a barcode with the camera" onScan={(code) => void onCamera(code)} className="!h-[26px]" />
        </div>
      </div>
      {note && <p className="mt-1 text-[12px] text-red-700" role="alert">{note}</p>}

      {open && (rows.length > 0 || (q.trim() && !loading)) && (
        <div className="absolute z-30 mt-1.5 max-h-80 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg shadow-slate-900/10 divide-y divide-slate-100">
          {rows.length > 0 && (
            <ul className="py-1">
              {rows.map((r, i) => {
                const isSelected = i === hi;
                const price = priceKind === "sale" ? r.sellPriceInc : r.purchasePriceExc;
                return (
                  <li
                    key={r.variationId}
                    onMouseDown={() => pick(r)}
                    onMouseEnter={() => setHi(i)}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-[13px] transition-colors ${
                      isSelected ? "bg-brand/10 text-brand-900 font-medium" : "hover:bg-slate-50 text-slate-800"
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className={`flex items-center gap-2 ${r.baseVariationId ? "pl-3" : ""}`}>
                        {r.baseVariationId ? <span className="text-slate-400">↳</span> : null}
                        <span className="truncate">{r.baseVariationId ? `${r.name} - ${r.variation}` : r.name}</span>
                        {r.variation !== "DEFAULT" && !r.baseVariationId && (
                          <span className="shrink-0 text-[11px] text-slate-500 rounded bg-slate-100 px-1.5 py-0.5">
                            {r.variation}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono mt-0.5">
                        <span>{r.sku}</span>
                        {r.unit && <span>· {r.unit}</span>}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-semibold tabular-nums text-slate-900">
                        ₹{qty(price)}
                      </span>
                      <div className="text-[10.5px] text-slate-400">
                        {priceKind === "sale" ? "sell price" : "cost"}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {onAddCustom && q.trim() && (
            <div className="p-1.5 bg-slate-50/60">
              <button
                type="button"
                onMouseDown={() => handleAddCustom(q)}
                onMouseEnter={() => setHi(rows.length)}
                className={`flex w-full cursor-pointer items-center justify-between rounded-md px-3 py-2 text-left text-[12.5px] transition-colors ${
                  hi === rows.length
                    ? "bg-indigo-600 text-white font-medium"
                    : "bg-indigo-50/80 text-indigo-900 hover:bg-indigo-100 font-medium"
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                      hi === rows.length
                        ? "bg-white text-indigo-700"
                        : "bg-indigo-600 text-white"
                    }`}
                  >
                    +
                  </span>
                  <span className="truncate">
                    Add &ldquo;<strong>{q.trim()}</strong>&rdquo; as custom / dummy item
                  </span>
                </div>
                <span
                  className={`shrink-0 text-[11px] ml-2 ${
                    hi === rows.length ? "text-indigo-100" : "text-indigo-500"
                  }`}
                >
                  Enter
                </span>
              </button>
            </div>
          )}

          {rows.length === 0 && !loading && !onAddCustom && (
            <div className="px-3 py-3 text-[12.5px] text-slate-500 text-center">
              No product matches &ldquo;{q}&rdquo;.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
