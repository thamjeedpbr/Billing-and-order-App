import { notFound } from "next/navigation";
import { can, ForbiddenError } from "@/lib/auth/session";
import { pageSession } from "@/lib/auth/page-session";
import { getPlan } from "@/lib/services/planning";
import { fmtDate, qty } from "@/lib/format";
import { printShell } from "@/lib/print/shell";
import { PrintShell } from "@/components/print/templates/shell";
import { heading } from "@/components/print/blocks/common";
import type { PrintDoc } from "@/lib/print/doc";
import { planOrders } from "@/lib/services/production-order";
import { ProductionOrderSheet } from "@/components/manufacturing/ProductionOrderSheet";

const q = (v: string | null | undefined) => qty(Number(v ?? 0));

/**
 * Production plan floor sheet (modules/production-planning.md §Screens E): the steps in order with what each takes,
 * boxes to write what was really used and made. No prices — it goes to the floor. Auto-prints.
 */
export default async function PlanPrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ as?: string }> }) {
  const session = await pageSession();
  if (!can(session, "mfg_planning.view")) throw new ForbiddenError("mfg_planning.view");
  const p = await getPlan(Number((await params).id), session);
  if (!p) notFound();
  const shell = await printShell(session, { kind: "goods_received", paper: "a4", locationId: p.location_id });
  // ?as=orders — a Production order sheet for every step (made steps print their production's figures)
  if ((await searchParams).as === "orders") {
    const sheets = await planOrders(session, p.id);
    const ar = !!heading(shell.head as PrintDoc, shell.s).ar;
    return (
      <PrintShell head={shell.head} s={shell.s} paper="a4" footer={false} title={{ en: "Production order", ar: ar ? "أمر تصنيع" : null }}
        meta={[["Plan no.", <span key="n" className="font-mono">{p.plan_no}</span>], ["Steps", String(sheets.length)]]}>
        {sheets.length === 0 && <p>This plan has no worked-out steps yet — approve it first.</p>}
        {sheets.map((o, i) => (
          <div key={i} style={i ? { breakBefore: "page", paddingTop: 8 } : undefined}>
            {i > 0 && <div className="mb-2 flex justify-between border-b-2 border-[var(--accent)] pb-1 font-bold"><span>Production order{ar && " · أمر تصنيع"}</span><span className="font-mono">{o.ref}</span></div>}
            <ProductionOrderSheet o={o} sym={shell.head.locale.symbol} ar={ar} tz={session.business!.timeZone} />
          </div>))}
      </PrintShell>
    );
  }
  const steps = [...p.steps].sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
  return (
    <PrintShell head={shell.head} s={shell.s} paper="a4" footer={false} title={{ en: "Production plan" }}
      meta={[["Plan no.", <span key="n" className="font-mono">{p.plan_no}</span>], ["Date", fmtDate(p.plan_date)], ...(p.due_date ? [["Due", fmtDate(p.due_date)] as [string, string]] : []), ["Location", p.location_name]]}>
      {p.status === "draft" && <div className="mb-3 rounded border border-gray-400 px-2 py-1 text-center font-semibold text-gray-700">DRAFT — not approved yet</div>}
      {p.status === "cancelled" && <div className="mb-3 rounded border border-red-400 px-2 py-1 text-center font-semibold text-red-700">CANCELLED</div>}
      <h3 className="mb-1 text-[12px] font-bold uppercase">What to make</h3>
      <table className="mb-4 w-full border-collapse text-[12px]">
        <thead><tr className="border-b border-black text-left"><th className="py-1">Product</th><th className="py-1">Recipe</th><th className="py-1 text-right">Qty</th><th className="py-1">Due</th><th className="py-1">For</th></tr></thead>
        <tbody>{p.targets.map((t) => (
          <tr key={t.id} className="border-b border-gray-200"><td className="py-1 font-semibold">{t.name}</td><td className="py-1">{t.recipeName ?? "—"}</td><td className="py-1 text-right tabular-nums">{q(t.quantity)} {t.unit}</td>
            <td className="py-1">{t.dueDate ? fmtDate(t.dueDate) : "—"}</td><td className="py-1">{t.links.map((l) => [l.docNo, l.contact].filter(Boolean).join(" · ")).join(", ")}</td></tr>))}</tbody>
      </table>
      <h3 className="mb-1 text-[12px] font-bold uppercase">Steps</h3>
      {steps.map((s, i) => (
        <div key={s.key} className="mb-3 break-inside-avoid rounded border border-gray-400 p-2">
          <div className="flex justify-between text-[13px] font-bold"><span>{i + 1}. Make {q(s.quantity)} {s.unit} {s.name}</span><span className="font-normal">{s.recipeName} × {q(s.multiplier)}</span></div>
          <table className="mt-1 w-full border-collapse text-[12px]">
            <thead><tr className="border-b border-gray-400 text-left"><th className="py-0.5">Material</th><th className="py-0.5 text-right">Take</th><th className="w-32 py-0.5 text-right">Used</th></tr></thead>
            <tbody>{s.ingredients.map((g) => <tr key={g.variationId} className="border-b border-gray-200"><td className="py-0.5">{g.name}</td><td className="py-0.5 text-right tabular-nums">{q(g.quantity)} {g.unit}</td><td className="py-0.5 text-right">______</td></tr>)}</tbody>
          </table>
          <div className="mt-1 text-[12px]">Made: {s.outputs.map((o) => `${o.name} ______ ${o.unit} (expected ${q(o.quantity)})`).join(" · ")}</div>
        </div>))}
      {p.materials.some((m) => Number(m.short) > 0) && <>
        <h3 className="mb-1 mt-2 text-[12px] font-bold uppercase">Short</h3>
        <ul className="text-[12px]">{p.materials.filter((m) => Number(m.short) > 0).map((m) => <li key={m.variationId}>{m.name}: {q(m.short)} {m.unit}{Number(m.onOrder) ? ` (${q(m.onOrder)} on order)` : ""}</li>)}</ul>
      </>}
      {p.notes && <p className="mt-3 text-[12px]">{p.notes}</p>}
      <div className="mt-10 grid grid-cols-2 gap-10 text-[11px]"><div className="border-t border-gray-400 pt-1">Made by</div><div className="border-t border-gray-400 pt-1 text-right">Checked by</div></div>
    </PrintShell>
  );
}
