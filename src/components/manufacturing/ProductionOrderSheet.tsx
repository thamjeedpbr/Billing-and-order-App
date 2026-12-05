import type { OrderSheet } from "@/lib/services/production-order";
import { fmtDate, fmtDateTime, num2, qty } from "@/lib/format";

/**
 * Production order — the printed sheet (modules/manufacturing.md §Production order print), laid out like the feed
 * mill's paper order: details box, product strip, raw-material table with blank rows to write in, totals, cost per
 * unit / per pack, selling price, labour, and By / For / Approval. Bilingual headings when `ar` is on.
 * Columns follow what the sheet knows: planned only (to make), actual only (made without a plan), or both.
 */
const q = (v: string | null | undefined) => (v == null ? "" : qty(Number(v)));
/** A heading in English, with its Arabic under it when the company prints bilingual. */
function L({ en, a, ar }: { en: string; a: string; ar: boolean }) {
  return <>{en}{ar && <div className="ar text-[0.95em] font-normal">{a}</div>}</>;
}

export function ProductionOrderSheet({ o, sym, ar, tz }: { o: OrderSheet; sym: string; ar: boolean; tz: string }) {
  const m = (v: string | null | undefined) => (v == null ? "" : `${sym}${num2(v)}`);
  const m4 = (v: string | null | undefined) => (v == null ? "" : `${sym}${Number(v).toFixed(Number(v) < 10 ? 3 : 2)}`);
  const planned = o.lines.some((l) => l.plannedQty != null);
  const actual = o.status === "final";
  const writeIn = !actual; // blank "used" column and spare rows to fill on the floor
  const cost = o.cost;
  const blanks = writeIn ? Math.max(3, 10 - o.lines.length) : 0;
  const packs = (v: string | null) => (o.pack && v != null ? qty(Number(v) / Number(o.pack.size)) : null);
  const box = "border border-black px-1.5 py-1";
  return (
    <div className="po text-[11.5px]">
      {o.status === "cancelled" && <div className="mb-2 border border-red-500 py-0.5 text-center font-bold text-red-700">CANCELLED</div>}
      {o.status === "planned" && <div className="mb-2 border border-black py-0.5 text-center font-semibold">PLANNED — from plan {o.planNo}, not made yet</div>}

      {/* details */}
      <table className="w-full border-collapse">
        <tbody>
          <tr>
            <td className={`${box} w-[18%] font-semibold`}><L ar={ar} en="Recipe" a="الوصفة" /></td><td className={`${box} w-[32%]`}>{o.recipe ? <>{o.recipe.name}{o.recipe.createdAt && <span className="muted"> · created {fmtDate(o.recipe.createdAt, tz)}</span>}</> : "Ad-hoc"}{o.multiplier && o.multiplier !== "1" && <span className="muted"> × {q(o.multiplier)}</span>}</td>
            <td className={`${box} w-[18%] font-semibold`}><L ar={ar} en="Order / batch no." a="رقم الدفعة" /></td><td className={`${box} w-[32%] font-mono font-semibold`}>{o.ref}{o.batchNo && o.batchNo !== o.ref && <span className="muted"> · lot {o.batchNo}</span>}</td>
          </tr>
          <tr>
            <td className={`${box} font-semibold`}><L ar={ar} en="Product" a="المنتج" /></td><td className={`${box} font-semibold`}>{o.product.name}</td>
            <td className={`${box} font-semibold`}><L ar={ar} en="Starting date" a="تاريخ البدء" /></td><td className={box}>{o.startDate ? fmtDate(o.startDate, tz) : ""}</td>
          </tr>
          <tr>
            <td className={`${box} font-semibold`}><L ar={ar} en="Planned production date" a="تاريخ الإنتاج المخطط" /></td><td className={box}>{o.plannedDate ? fmtDate(o.plannedDate, tz) : ""}{o.planNo && <span className="muted"> · plan {o.planNo}</span>}</td>
            <td className={`${box} font-semibold`} rowSpan={2}><L ar={ar} en="Production completed" a="اكتمل الإنتاج" /></td>
            <td className={box}>Date: <b>{o.completedAt ? fmtDateTime(o.completedAt, tz) : ""}</b></td>
          </tr>
          <tr>
            <td className={`${box} font-semibold`}><L ar={ar} en={`Quantity (${o.product.unit || "units"})`} a="الكمية" /></td><td className={`${box} font-semibold`}>{q(o.requiredQty)} {o.product.unit}{packs(o.requiredQty) && <span className="muted"> = {packs(o.requiredQty)} {o.pack!.name}</span>}</td>
            <td className={box}>Produced: <b>{o.producedQty != null ? `${q(o.producedQty)} ${o.product.unit}` : "__________"}</b>{o.wastedQty && Number(o.wastedQty) > 0 && <span> · wasted {q(o.wastedQty)}</span>} · Required: <b>{q(o.requiredQty)}</b></td>
          </tr>
        </tbody>
      </table>

      {/* product strip */}
      <table className="mt-2 w-full border-collapse">
        <tbody><tr>
          <td className={`${box} w-[18%] font-semibold`}><L ar={ar} en="Product ID" a="رمز المنتج" /></td><td className={`${box} w-[32%] font-mono font-semibold`}>{o.product.code}</td>
          <td className={`${box} w-[50%]`} rowSpan={2}>
            <div className="grid grid-cols-[auto_1fr] gap-x-3">
              {o.pack && <><span className="muted">{o.pack.name} size</span><b>{q(o.pack.size)} {o.product.unit}</b></>}
              {o.mixing && <><span className="muted">Mixing size</span><b>{q(o.mixing.actual ?? o.mixing.planned)} {o.mixing.unit}</b></>}
              {o.multiplier && <><span className="muted">Mixing number</span><b>{q(o.multiplier)}</b></>}
              {o.pack && <><span className="muted">{o.pack.name}s</span><b>{packs(o.producedQty ?? o.requiredQty)}</b></>}
              <span className="muted">Location</span><b>{o.location}</b>
            </div>
          </td>
        </tr><tr>
          <td className={`${box} font-semibold`}><L ar={ar} en="Product name" a="اسم المنتج" /></td><td className={`${box} font-semibold`}>{o.product.name}</td>
        </tr></tbody>
      </table>

      {/* raw materials */}
      <table className="mt-2 w-full border-collapse">
        <thead>
          <tr className="bg-[var(--head)] text-center align-bottom font-semibold">
            <th className={`${box} w-7`}>Sr<br />No</th>
            <th className={`${box} w-20`}><L ar={ar} en="Item code" a="رمز الصنف" /></th>
            <th className={`${box} text-left`}><L ar={ar} en="Name of the raw material" a="اسم المادة الخام" /></th>
            {planned && <><th className={box}><L ar={ar} en={actual ? "Planned qty" : "Qty of ingredients"} a="الكمية" /></th>{cost && <><th className={box}><L ar={ar} en="Cost / unit" a="التكلفة للوحدة" /></th><th className={box}><L ar={ar} en={actual ? "Planned cost" : "Total cost"} a="التكلفة" /></th></>}</>}
            {(actual || writeIn) && <><th className={box}><L ar={ar} en="Total qty used" a="الكمية المستخدمة" /></th>{cost && actual && <><th className={box}><L ar={ar} en="Cost / unit" a="التكلفة للوحدة" /></th><th className={box}><L ar={ar} en="Total cost" a="إجمالي التكلفة" /></th></>}</>}
            {planned && actual && <th className={box}>Diff.</th>}
          </tr>
        </thead>
        <tbody>
          {o.lines.map((l, i) => { const diff = planned && actual && l.plannedQty != null && l.actualQty != null ? Number(l.actualQty) - Number(l.plannedQty) : null; return (
            <tr key={i} className="tabular-nums">
              <td className={`${box} text-center`}>{i + 1}</td><td className={`${box} font-mono`}>{l.code}</td>
              <td className={box}>{l.name}{l.note === "extra" && <i className="muted"> (not in plan)</i>}{l.note === "not_used" && <i className="muted"> (not used)</i>}</td>
              {planned && <><td className={`${box} text-right whitespace-nowrap`}>{q(l.plannedQty)} {l.plannedQty != null && l.unit}</td>{cost && <><td className={`${box} text-right whitespace-nowrap`}>{m4(l.plannedUnitCost)}</td><td className={`${box} text-right whitespace-nowrap`}>{m(l.plannedCost)}</td></>}</>}
              {(actual || writeIn) && <><td className={`${box} text-right whitespace-nowrap font-semibold`}>{actual ? `${q(l.actualQty)} ${l.unit}` : ""}</td>{cost && actual && <><td className={`${box} text-right whitespace-nowrap`}>{m4(l.actualUnitCost)}</td><td className={`${box} text-right whitespace-nowrap`}>{m(l.actualCost)}</td></>}</>}
              {planned && actual && <td className={`${box} text-right whitespace-nowrap ${diff && diff > 0 ? "font-semibold" : ""}`}>{diff == null || Math.abs(diff) < 0.00005 ? "" : `${diff > 0 ? "+" : "−"}${qty(Math.abs(diff))}`}</td>}
            </tr>); })}
          {Array.from({ length: blanks }, (_, i) => (
            <tr key={`b${i}`} className="h-[22px]"><td className={`${box} text-center muted`}>{o.lines.length + i + 1}</td><td className={box} /><td className={box} />
              {planned && <><td className={box} />{cost && <><td className={box} /><td className={box} /></>}</>}<td className={box} /></tr>))}
          <tr className="font-bold tabular-nums">
            <td className={`${box} text-right whitespace-nowrap`} colSpan={3}>{o.mixing ? `Total ingredients / ${o.mixing.unit}` : "Total"}</td>
            {planned && <><td className={`${box} text-right whitespace-nowrap`}>{o.mixing?.planned ? q(o.mixing.planned) : ""}</td>{cost && <><td className={box} /><td className={`${box} text-right whitespace-nowrap`}>{m(cost.materials.planned)}</td></>}</>}
            {(actual || writeIn) && <><td className={`${box} text-right whitespace-nowrap`}>{o.mixing?.actual ? q(o.mixing.actual) : ""}</td>{cost && actual && <><td className={box} /><td className={`${box} text-right whitespace-nowrap`}>{m(cost.materials.actual)}</td></>}</>}
            {planned && actual && <td className={box} />}
          </tr>
        </tbody>
      </table>

      {/* cost summary */}
      {cost && <table className="ml-auto mt-2 w-[62%] border-collapse tabular-nums">
        <thead><tr className="bg-[var(--head)] font-semibold"><th className={`${box} text-left`} /><th className={`${box} text-right`}>{actual ? (planned ? "Planned" : "") : "Planned"}</th>{actual && <th className={`${box} text-right`}>{planned ? "Actual" : "Amount"}</th>}</tr></thead>
        <tbody>
          <tr><td className={box}><L ar={ar} en="Raw materials" a="المواد الخام" /></td><td className={`${box} text-right`}>{actual && !planned ? "" : m(cost.materials.planned)}</td>{actual && <td className={`${box} text-right`}>{m(cost.materials.actual)}</td>}</tr>
          <tr><td className={box}><L ar={ar} en="Labour & production cost" a="أجور العمال" /></td><td className={`${box} text-right`}>{actual && !planned ? "" : m(cost.labour.planned)}</td>{actual && <td className={`${box} text-right`}>{m(cost.labour.actual)}</td>}</tr>
          <tr className="font-bold"><td className={box}><L ar={ar} en="Total cost" a="إجمالي التكلفة" /></td><td className={`${box} text-right`}>{actual && !planned ? "" : m(cost.total.planned)}</td>{actual && <td className={`${box} text-right`}>{m(cost.total.actual)}</td>}</tr>
          <tr><td className={box}><L ar={ar} en={`Cost per ${o.product.unit || "unit"}`} a="التكلفة للوحدة" /></td><td className={`${box} text-right`}>{actual && !planned ? "" : m4(cost.perUnit.planned)}</td>{actual && <td className={`${box} text-right font-semibold`}>{m4(cost.perUnit.actual)}</td>}</tr>
          {cost.perPack && <tr className="font-semibold"><td className={box}><L ar={ar} en={`Total cost per ${o.pack!.name}`} a="التكلفة لكل كيس" /></td><td className={`${box} text-right`}>{actual && !planned ? "" : m4(cost.perPack.planned)}</td>{actual && <td className={`${box} text-right`}>{m4(cost.perPack.actual)}</td>}</tr>}
          {o.sellPrice && <tr><td className={box}><L ar={ar} en={`Selling price${o.sellPrice.perPack ? ` per ${o.pack!.name}` : ` per ${o.product.unit || "unit"}`}`} a="سعر البيع" /></td>
            <td className={`${box} text-right font-semibold`} colSpan={actual ? 2 : 1}>{m(o.sellPrice.perPack ?? o.sellPrice.perUnit)}{(() => { const c = Number((o.sellPrice.perPack ? (cost.perPack?.actual ?? cost.perPack?.planned) : (cost.perUnit.actual ?? cost.perUnit.planned)) ?? 0); const s = Number(o.sellPrice.perPack ?? o.sellPrice.perUnit); return c > 0 && s > 0 ? <span className="muted font-normal"> · margin {num2(((s - c) / s) * 100)}%</span> : null; })()}</td></tr>}
        </tbody>
      </table>}
      {!cost && <div className="mt-2 border border-black px-1.5 py-1"><b>Labour & production cost:</b> ____________</div>}

      {o.outputs.length > 1 && <div className="mt-2"><b>Outputs of this batch:</b> {o.outputs.map((x) => `${x.name} ${q(x.qty)} ${x.unit}${x.isPrimary ? " (main)" : ""}`).join(" · ")}</div>}
      {o.notes && <div className="mt-2 whitespace-pre-wrap"><b>Notes:</b> {o.notes}</div>}

      {/* sign-off */}
      <div className="mt-8 grid grid-cols-3 gap-6">
        <div><div className="font-semibold">By:</div><div className="mt-5 border-t border-black pt-0.5">{o.by ?? ""}</div></div>
        <div className="text-center"><div className="font-semibold">For:</div><div className="mt-1">{[...o.forWhom, ...(o.forStock ? ["stock"] : [])].join(" + ")}</div></div>
        <div className="text-right"><div className="font-semibold">Approval:</div><div className="mt-5 border-t border-black pt-0.5" /></div>
      </div>
    </div>
  );
}
