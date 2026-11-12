"use client";
import { Fragment, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterMakeItems, counterMakeStock, counterRecipes, type CounterMakeItem, type CounterRecipe } from "@/lib/services/counter-production";
import { recipeForProductionAction } from "@/lib/services/manufacturing";
import { toast } from "@/components/ui/toast";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";

type RecipeLines = NonNullable<Awaited<ReturnType<typeof recipeForProductionAction>>>;
/** A line of the batch. `qty` is what the person typed; for a recipe output it is null until they weigh it (the expected figure stands). */
type Line = { variationId: number; name: string; unit: string | null; stock: number | null; qty: string; isPrimary?: boolean };
type RecipeOut = { variationId: number; name: string; unit: string | null; perBatch: Decimal; isPrimary: boolean; weighed: string | null };
type Done = { docNo: string | null; title: string; draft: boolean; made: Array<{ name: string; qty: string; unit: string | null }>; used: Array<{ name: string; qty: string; unit: string | null }> };

const num = (v: string | null | undefined) => { try { return !v || v.trim() === "" ? new Decimal(0) : new Decimal(v); } catch { return new Decimal(0); } };
const clean = (v: string) => v.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 10);
const show = (d: Decimal) => d.toDecimalPlaces(3).toString();
const label = (name: string, variation: string) => name + (variation && variation !== "DEFAULT" ? ` - ${variation}` : "");
const big = "h-16 w-full rounded-2xl border border-line px-4 text-[28px] font-bold tabular-nums outline-none focus:border-accent";

/**
 * Simple POS › More › Make stock (docs/mockups/simple-make-stock.html). Pick a recipe the owner made, type how much went
 * in, weigh what came out — or, with no recipe, list what went in and what came out. Weights only, never cost. Recipes
 * are not made here (Recipes screen). Saves a production (counter-production.ts): final, or a draft for the owner to
 * check when this person may not finalise. In practice mode nothing is saved.
 */
export function SimpleMakeSheet({ locationId, practice = false, onClose }: { locationId: number; practice?: boolean; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [view, setView] = useState<"start" | "recipe" | "free" | "pick" | "entry">("start");
  const [recipes, setRecipes] = useState<CounterRecipe[] | null>(null);
  const [rq, setRq] = useState("");
  // with a recipe
  const [recipe, setRecipe] = useState<RecipeLines | null>(null);
  const [mainQty, setMainQty] = useState("");
  const [rOuts, setROuts] = useState<RecipeOut[]>([]);
  // no recipe
  const [ins, setIns] = useState<Line[]>([]);
  const [outs, setOuts] = useState<Line[]>([]);
  const [side, setSide] = useState<"in" | "out">("in");
  const [iq, setIq] = useState("");
  const [items, setItems] = useState<CounterMakeItem[] | null>(null);
  const [entry, setEntry] = useState<{ index: number; line: Line } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    counterRecipes().then((r) => { if (!live) return; setRecipes(r); if (!r.length) setView("free"); }).catch(() => { if (live) { setRecipes([]); setView("free"); } });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (view !== "pick") return;
    let live = true;
    const h = setTimeout(() => { counterMakeItems(iq, side, locationId).then((r) => { if (live) setItems(r); }).catch(() => { if (live) setItems([]); }); }, iq ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [iq, view, side, locationId]);

  // ---- with a recipe: the first input is the one weighed; everything else follows the recipe
  const gross = (i: RecipeLines["ingredients"][number]) => num(String(i.quantity)).mul(new Decimal(1).plus(num(String(i.wastePercent)).div(100)));
  const main = recipe?.ingredients[0] ?? null;
  const mult = main && gross(main).gt(0) ? num(mainQty).div(gross(main)) : new Decimal(0);
  const outQty = (o: RecipeOut) => (o.weighed != null ? num(o.weighed) : o.perBatch.mul(mult));
  const recipeIns = (recipe?.ingredients ?? []).map((i) => ({ variationId: i.variationId, name: label(i.productName, i.variationName), unit: i.unit, stock: i.stockOnHand, qty: gross(i).mul(mult) }));

  const openRecipe = (r: CounterRecipe) => {
    setErr(null);
    start(async () => {
      const lines = await recipeForProductionAction(r.id, locationId).catch(() => null);
      if (!lines || !lines.ingredients.length || !lines.outputs.length) return toast(t("This recipe has nothing to make. Check it on the Recipes screen."), "error");
      setRecipe(lines); setMainQty("");
      setROuts(lines.outputs.map((o) => ({ variationId: o.variationId, name: label(o.productName, o.variationName), unit: o.unit, perBatch: num(String(o.quantity)), isPrimary: o.isPrimary, weighed: null })));
      setView("recipe");
    });
  };

  // ---- no recipe: the item picker and the quantity box, as in Buy stock
  const list = side === "in" ? ins : outs;
  const setList = side === "in" ? setIns : setOuts;
  const openPicker = (s: "in" | "out") => { setSide(s); setIq(""); setItems(null); setView("pick"); };
  const pick = (it: CounterMakeItem) => {
    const other = side === "in" ? outs : ins;
    if (other.some((l) => l.variationId === it.variationId)) return toast(t("{name} is already in the other list", { name: it.name }), "error");
    const at = list.findIndex((l) => l.variationId === it.variationId);
    setEntry(at >= 0 ? { index: at, line: list[at]! } : { index: -1, line: { variationId: it.variationId, name: it.name, unit: it.unit, stock: it.stock, qty: "" } });
    setView("entry");
  };
  const saveEntry = () => {
    if (!entry) return;
    if (num(entry.line.qty).lte(0)) return toast(t("Enter the quantity"), "error");
    setList((ls) => (entry.index >= 0 ? ls.map((l, i) => (i === entry.index ? entry.line : l)) : [...ls, { ...entry.line, isPrimary: side === "out" && ls.length === 0 }]));
    setEntry(null); setView("free");
  };
  const removeLine = (s: "in" | "out", i: number) => (s === "in" ? setIns : setOuts)((ls) => {
    const n = ls.filter((_, j) => j !== i);
    if (s === "out" && n.length && !n.some((l) => l.isPrimary)) n[0] = { ...n[0]!, isPrimary: true };
    return n;
  });
  const makeMain = (i: number) => setOuts((ls) => ls.map((l, j) => ({ ...l, isPrimary: j === i })));

  // ---- loss: only when everything is in the same unit (kg in, kg out); otherwise there is nothing to compare
  const loss = (() => {
    const inL = view === "recipe" ? recipeIns.map((i) => ({ unit: i.unit, q: i.qty })) : ins.map((l) => ({ unit: l.unit, q: num(l.qty) }));
    const outL = view === "recipe" ? rOuts.map((o) => ({ unit: o.unit, q: outQty(o) })) : outs.map((l) => ({ unit: l.unit, q: num(l.qty) }));
    const units = new Set([...inL, ...outL].map((x) => (x.unit ?? "").toLowerCase()));
    if (units.size !== 1 || !inL.length || !outL.length) return null;
    const a = inL.reduce((s, x) => s.plus(x.q), new Decimal(0)), b = outL.reduce((s, x) => s.plus(x.q), new Decimal(0));
    if (a.lte(0)) return null;
    return { qty: a.minus(b), pct: a.minus(b).div(a).mul(100), unit: [...units][0] || "", made: b, went: a };
  })();

  const readyRecipe = !!recipe && mult.gt(0) && rOuts.some((o) => outQty(o).gt(0));
  const readyFree = ins.length > 0 && outs.some((l) => num(l.qty).gt(0));
  const shortIn = (l: { stock: number | null; qty: Decimal }) => l.stock != null && l.qty.gt(l.stock);

  const save = () => {
    setErr(null);
    const isRecipe = view === "recipe" && recipe;
    const ingredients = isRecipe ? recipeIns.map((i) => ({ variationId: i.variationId, quantity: i.qty.toDecimalPlaces(4).toString() })) : ins.map((l) => ({ variationId: l.variationId, quantity: l.qty }));
    const outputs = isRecipe
      ? rOuts.map((o) => ({ variationId: o.variationId, expectedQty: o.perBatch.mul(mult).toDecimalPlaces(4).toString(), quantity: outQty(o).toDecimalPlaces(4).toString(), isPrimary: o.isPrimary }))
      : outs.map((l) => ({ variationId: l.variationId, expectedQty: l.qty, quantity: l.qty, isPrimary: !!l.isPrimary }));
    const title = isRecipe ? recipe.name : t("No recipe");
    const made = (isRecipe ? rOuts.map((o) => ({ name: o.name, qty: show(outQty(o)), unit: o.unit })) : outs.map((l) => ({ name: l.name, qty: show(num(l.qty)), unit: l.unit }))).filter((m) => num(m.qty).gt(0));
    const used = isRecipe ? recipeIns.map((i) => ({ name: i.name, qty: show(i.qty), unit: i.unit })) : ins.map((l) => ({ name: l.name, qty: show(num(l.qty)), unit: l.unit }));
    if (practice) { setDone({ docNo: null, title, draft: false, made, used }); return; }
    start(async () => {
      const r = await counterMakeStock({ locationId, recipeId: isRecipe ? recipe.id : null, batchMultiplier: isRecipe ? mult.toDecimalPlaces(4).toString() : 1, ingredients, outputs }).catch(() => null);
      if (!r) { const m = t("Could not save. Check the connection and try again."); setErr(m); return toast(m, "error"); }
      if (!r.ok) { setErr(r.error.message); return toast(r.error.message, "error"); }
      if (r.data.noOutput.length) toast(t("Nothing came out as {names}, so its share of the cost went to the other items", { names: r.data.noOutput.join(", ") }), "info");
      setDone({ docNo: r.data.docNo, title, draft: r.data.draft, made, used });
      router.refresh();
    });
  };
  const again = () => {
    setDone(null); setErr(null); setIns([]); setOuts([]); setMainQty("");
    setROuts((ls) => ls.map((o) => ({ ...o, weighed: null })));
    // the same recipe stays open; a batch with no recipe starts empty
    setView(recipe && view === "recipe" ? "recipe" : recipes?.length ? "start" : "free");
  };

  const title = t("Make stock");
  const unitOf = (u: string | null) => (u ? ` ${u}` : "");
  const back = (to: typeof view) => <button type="button" onClick={() => { setErr(null); setView(to); }} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>;
  const errBox = err && <div role="alert" className="mt-3 rounded-2xl border border-stop/40 bg-stop-soft px-4 py-3 text-[15px] font-medium text-stop">{err}</div>;
  const lossRow = loss && (
    <div className={`mt-3 flex items-center justify-between rounded-2xl px-4 py-3 text-[15px] ${loss.qty.lt(0) ? "bg-stop-soft text-stop" : "bg-zebra text-ink-soft"}`}>
      <span>{loss.qty.lt(0) ? t("More came out than went in. Check the weights.") : t("Loss (waste, bones, water)")}</span>
      {loss.qty.gte(0) && <b className="tabular-nums text-ink">{show(loss.qty)}{unitOf(loss.unit)} · {loss.pct.toDecimalPlaces(0).toString()}%</b>}
    </div>
  );
  const goButton = (ready: boolean, sub: string) => (
    <button type="button" disabled={pending || !ready} onClick={save} className="mt-3 flex h-[68px] w-full flex-col items-center justify-center rounded-2xl bg-accent text-white shadow-lg active:scale-[.98] disabled:opacity-40">
      <span className="text-[20px] font-black">{pending ? t("Saving…") : t("✓ ADD TO STOCK")}</span>
      {!pending && sub && <span className="text-[13px] font-medium opacity-85">{sub}</span>}
    </button>
  );

  if (done) {
    return (
      <Sheet title={title} onClose={onClose} width="w-[460px]" zIndex="z-[160]">
        <div className="py-3 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent text-[34px] text-white">✓</div>
          <div className="text-[22px] font-bold">{practice ? t("Practice: nothing was saved") : done.draft ? t("Saved for the owner to check") : t("Added to stock")}</div>
          <div className="mt-1 text-[15px] text-ink-soft">{done.title}{done.docNo ? ` · ${done.docNo}` : ""}</div>
          {done.draft && <div className="mt-1 text-[15px]">{t("Stock changes when the owner finalises it in Productions.")}</div>}
        </div>
        <div className="mb-3 rounded-2xl bg-zebra px-4 py-2 text-[16px]">
          {done.made.map((m) => <div key={m.name} className="flex justify-between py-1"><span>{m.name}</span><b className="tabular-nums">+ {m.qty}{unitOf(m.unit)}</b></div>)}
          {done.used.map((m, i) => <div key={m.name} className={`flex justify-between py-1 text-ink-soft ${i === 0 ? "mt-1 border-t border-line pt-2" : ""}`}><span>{t("{name} used", { name: m.name })}</span><b className="tabular-nums font-semibold">− {m.qty}{unitOf(m.unit)}</b></div>)}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className="h-14 rounded-2xl bg-white text-[17px] font-semibold ring-1 ring-line active:bg-zebra">{t("Make more")}</button>
          <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-brand text-[17px] font-bold text-white active:scale-[.98]">{t("Done")}</button>
        </div>
      </Sheet>
    );
  }

  let body: React.ReactNode;
  if (view === "start") {
    const shown = (recipes ?? []).filter((r) => !rq.trim() || `${r.name} ${r.inputs} ${r.outputs}`.toLowerCase().includes(rq.trim().toLowerCase()));
    body = (
      <>
        {(recipes?.length ?? 0) > 6 && <input autoFocus value={rq} onChange={(e) => setRq(e.target.value)} placeholder={t("Search recipe")} className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />}
        <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("Use a recipe")}</div>
        <div className="grid max-h-[52vh] gap-2 overflow-auto">
          {recipes === null && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {shown.map((r) => (
            <button key={r.id} type="button" disabled={pending} onClick={() => openRecipe(r)} className="flex min-h-[72px] items-center gap-3 rounded-2xl bg-white px-4 py-2 text-left ring-1 ring-line active:bg-brand-soft disabled:opacity-60">
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-semibold">{r.name}{r.usedToday && <span className="ml-2 rounded-md bg-brand-soft px-2 py-0.5 align-[2px] text-[12px] font-semibold text-brand-2">{t("Used today")}</span>}</span>
                <span className="block truncate text-[14px] text-ink-soft">{r.inputs} → {r.outputs}</span>
              </span>
              <span className="text-[22px] text-ink-soft">›</span>
            </button>
          ))}
          {recipes !== null && recipes.length > 0 && shown.length === 0 && <div className="py-4 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
        </div>
        <button type="button" onClick={() => setView("free")} className="mt-2 flex min-h-[72px] w-full items-center gap-3 rounded-2xl border-2 border-dashed border-[#b8cbee] px-4 py-2 text-left text-brand-2 active:bg-brand-soft">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-brand-soft text-[26px] font-semibold">+</span>
          <span><span className="block text-[17px] font-bold">{t("No recipe")}</span><span className="block text-[14px] text-ink-soft">{t("Add what went in and what came out")}</span></span>
        </button>
      </>
    );
  } else if (view === "recipe" && recipe && main) {
    const mainShort = recipeIns[0] && shortIn(recipeIns[0]);
    body = (
      <>
        <button type="button" onClick={() => setView("start")} className="mb-3 flex w-full items-center justify-between rounded-2xl bg-white px-4 py-3 text-left ring-1 ring-line active:bg-zebra">
          <span><span className="block text-[17px] font-semibold">{recipe.name}</span><span className="block text-[14px] text-accent">{t("Change")}</span></span>
        </button>
        <div className="rounded-2xl bg-zebra px-4 py-3">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="make-main" className="text-[17px] font-semibold">{label(main.productName, main.variationName)}</label>
            <span className={`text-[13.5px] ${mainShort ? "font-semibold text-stop" : "text-ink-soft"}`}>{t("{qty} in stock", { qty: `${show(num(String(main.stockOnHand)))}${unitOf(main.unit)}` })}</span>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <input id="make-main" autoFocus value={mainQty} onChange={(e) => setMainQty(clean(e.target.value))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); document.querySelector<HTMLInputElement>("[data-make-out]")?.focus(); } }} inputMode="decimal" placeholder={t("How much went in?")} className={`${big} bg-white placeholder:text-[18px] placeholder:font-medium`} />
            {main.unit && <span className="text-[18px] text-ink-soft">{main.unit}</span>}
          </div>
          {recipeIns.length > 1 && mult.gt(0) && (
            <div className="mt-2 text-[14px] text-ink-soft">{t("Also uses")}: {recipeIns.slice(1).map((i) => <span key={i.variationId} className={shortIn(i) ? "font-semibold text-stop" : ""}>{i.name} {show(i.qty)}{unitOf(i.unit)}</span>).reduce<React.ReactNode[]>((a, x, k) => (k ? [...a, ", ", x] : [x]), [])}</div>
          )}
        </div>
        <div className="mb-1.5 mt-4 text-[14px] font-semibold text-ink-soft">{t("What came out? Weigh each one")}</div>
        <div className="overflow-hidden rounded-2xl ring-1 ring-line">
          <div className="grid grid-cols-[1fr_76px_118px] gap-2 bg-zebra px-3 py-1.5 text-[12.5px] font-semibold text-ink-soft"><span>{t("Item")}</span><span className="text-right">{t("Expected")}</span><span className="text-right">{t("Weighed")}</span></div>
          {rOuts.map((o, i) => (
            <div key={o.variationId} className="grid grid-cols-[1fr_76px_118px] items-center gap-2 border-t border-line-soft px-3 py-2">
              <span className="min-w-0"><span className="block truncate text-[16px] font-semibold">{o.name}</span>{o.isPrimary && <span className="block text-[12.5px] text-ink-soft">{t("Main item")}</span>}</span>
              <span className="text-right text-[15px] tabular-nums text-ink-soft">{mult.gt(0) ? show(o.perBatch.mul(mult)) : "—"}</span>
              <input data-make-out value={o.weighed ?? (mult.gt(0) ? show(o.perBatch.mul(mult)) : "")} onFocus={(e) => e.target.select()}
                onChange={(e) => { const v = clean(e.target.value); setROuts((ls) => ls.map((x, j) => (j === i ? { ...x, weighed: v } : x))); }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const all = [...document.querySelectorAll<HTMLInputElement>("[data-make-out]")]; all[all.indexOf(e.currentTarget) + 1]?.focus(); } }}
                inputMode="decimal" aria-label={t("{name} weighed", { name: o.name })}
                className={`h-12 w-full rounded-xl border px-3 text-right text-[19px] font-bold tabular-nums outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 ${o.weighed == null ? "border-line text-ink-soft" : "border-line"}`} />
            </div>
          ))}
        </div>
        {lossRow}
        {errBox}
        {goButton(readyRecipe, loss ? t("{made} made from {went}", { made: `${show(loss.made)}${unitOf(loss.unit)}`, went: `${show(loss.went)}${unitOf(loss.unit)}` }) : "")}
        {back("start")}
      </>
    );
  } else if (view === "pick") {
    body = (
      <>
        <div className="mb-1 text-[14px] font-semibold text-ink-soft">{side === "in" ? t("What went in?") : t("What came out?")}</div>
        <input autoFocus value={iq} onChange={(e) => setIq(e.target.value)} placeholder={t("Search or scan")} className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
        <div className="grid max-h-[55vh] grid-cols-2 gap-2 overflow-auto sm:grid-cols-3">
          {items === null && <div className="col-span-full py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {items?.length === 0 && <div className="col-span-full py-6 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
          {items?.map((it, i) => (<Fragment key={it.variationId}>
            {it.usedBefore && i === 0 && <div className="col-span-full px-1 text-[13px] font-semibold text-brand-2">{side === "in" ? t("Used before") : t("Made before")}</div>}
            {!it.usedBefore && i > 0 && items[i - 1]!.usedBefore && <div className="col-span-full mt-1 px-1 text-[13px] font-semibold text-ink-soft">{t("All items")}</div>}
            <button type="button" onClick={() => pick(it)} className={`flex min-h-[72px] flex-col items-center justify-center rounded-2xl px-2 py-2 text-center ring-1 active:bg-brand-soft ${it.usedBefore ? "bg-brand-soft/50 ring-[#c9d9f8]" : "bg-white ring-line"}`}>
              <span className="line-clamp-2 break-words text-[16px] font-semibold">{it.name}</span>
              <span className="text-[13px] text-ink-soft">{t("{qty} in stock", { qty: `${show(num(String(it.stock ?? 0)))}${unitOf(it.unit)}` })}</span>
            </button>
          </Fragment>))}
        </div>
        <button type="button" onClick={() => setView("free")} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
      </>
    );
  } else if (view === "entry" && entry) {
    const short = side === "in" && entry.line.stock != null && num(entry.line.qty).gt(entry.line.stock);
    body = (
      <>
        <div className="mb-3 rounded-2xl bg-zebra px-4 py-3">
          <div className="text-[18px] font-semibold">{entry.line.name}</div>
          {entry.line.stock != null && <div className={`text-[14px] ${short ? "font-semibold text-stop" : "text-ink-soft"}`}>{t("{qty} in stock", { qty: `${show(num(String(entry.line.stock)))}${unitOf(entry.line.unit)}` })}</div>}
        </div>
        <label htmlFor="make-qty" className="mb-1 block text-[14px] font-semibold text-ink-soft">{side === "in" ? t("How much went in?") : t("How much came out?")}{entry.line.unit ? ` (${entry.line.unit})` : ""}</label>
        <input id="make-qty" autoFocus value={entry.line.qty} onChange={(e) => setEntry((x) => (x ? { ...x, line: { ...x.line, qty: clean(e.target.value) } } : x))} onKeyDown={(e) => { if (e.key === "Enter") saveEntry(); }} inputMode="decimal" placeholder="0" className={big} />
        <button type="button" onClick={saveEntry} className="mt-3 h-14 w-full rounded-2xl bg-brand text-[18px] font-bold text-white active:scale-[.98]">{entry.index >= 0 ? t("Update") : t("Add")}</button>
        <button type="button" onClick={() => { setEntry(null); setView(entry.index >= 0 ? "free" : "pick"); }} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
      </>
    );
  } else {
    const row = (s: "in" | "out", l: Line, i: number) => {
      const short = s === "in" && shortIn({ stock: l.stock, qty: num(l.qty) });
      return (
        <div key={l.variationId} className={`flex items-center gap-2 rounded-2xl bg-white py-2 pl-4 pr-2 ring-1 ${short ? "ring-2 ring-stop" : "ring-line"}`}>
          <button type="button" onClick={() => { setSide(s); setEntry({ index: i, line: l }); setView("entry"); }} className="min-w-0 flex-1 text-left">
            <span className="block truncate text-[16px] font-semibold">{l.name}</span>
            <span className={`block text-[13.5px] ${short ? "font-medium text-stop" : "text-ink-soft"}`}>
              {s === "in" ? (short ? t("Only {qty} in stock", { qty: `${show(num(String(l.stock)))}${unitOf(l.unit)}` }) : t("{qty} in stock", { qty: `${show(num(String(l.stock ?? 0)))}${unitOf(l.unit)}` })) : l.isPrimary ? t("Main item") : null}
            </span>
          </button>
          {s === "out" && !l.isPrimary && outs.length > 1 && <button type="button" onClick={() => makeMain(i)} className="h-10 rounded-xl px-2 text-[13px] font-semibold text-accent active:bg-brand-soft">{t("Make main")}</button>}
          <span className="whitespace-nowrap text-[18px] font-bold tabular-nums">{show(num(l.qty))}{unitOf(l.unit)}</span>
          <button type="button" onClick={() => removeLine(s, i)} aria-label={t("Remove {name}", { name: l.name })} className="h-10 w-10 rounded-xl text-[17px] text-ink-soft active:bg-zebra">✕</button>
        </div>
      );
    };
    body = (
      <>
        <div className="mb-1.5 flex items-baseline justify-between"><span className="text-[15.5px] font-bold">{t("What went in")}</span><span className="text-[13.5px] text-ink-soft">{t("Taken out of stock")}</span></div>
        <div className="grid gap-2">{ins.map((l, i) => row("in", l, i))}</div>
        <button type="button" onClick={() => openPicker("in")} className="mt-2 flex h-14 w-full items-center justify-center rounded-2xl bg-brand-soft text-[17px] font-semibold text-brand-2 active:scale-[.98]">+ {t("Add what went in")}</button>
        <div className="mb-1.5 mt-4 flex items-baseline justify-between"><span className="text-[15.5px] font-bold">{t("What came out")}</span><span className="text-[13.5px] text-ink-soft">{t("Added to stock")}</span></div>
        <div className="grid gap-2">{outs.map((l, i) => row("out", l, i))}</div>
        <button type="button" onClick={() => openPicker("out")} className="mt-2 flex h-14 w-full items-center justify-center rounded-2xl bg-brand-soft text-[17px] font-semibold text-brand-2 active:scale-[.98]">+ {t("Add what came out")}</button>
        {lossRow}
        {errBox}
        {goButton(readyFree, loss ? t("{made} made from {went}", { made: `${show(loss.made)}${unitOf(loss.unit)}`, went: `${show(loss.went)}${unitOf(loss.unit)}` }) : "")}
        {recipes && recipes.length > 0 && back("start")}
      </>
    );
  }

  return (
    <Sheet title={title} onClose={onClose} width="w-[560px]" zIndex="z-[160]">
      {body}
      {(view === "start" || (view === "free" && !recipes?.length)) && <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>}
    </Sheet>
  );
}
