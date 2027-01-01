import "../src/lib/env/load";
import Module from "node:module";
import path from "node:path";

/**
 * pnpm products:dedupe --business <id> [--run] [--purge] [--limit N] [--concurrency N]
 *
 * Settings › Conflicts in bulk: every set of possible duplicate products (same name, or same barcode — chained, so a
 * product in two sets joins both) is merged into its ORIGINAL, the oldest one (lowest id). Uses the same merge as the
 * page (services/duplicates.ts mergeProductsTx): stock, prices and links move to the original; with --purge their bill
 * lines move too and the others are deleted for good (one with stock history is hidden instead — the ledger is
 * append-only), else they are only hidden. One transaction per set, so a set that
 * can't merge (a variation the original lacks) is reported and the rest go on.
 *
 * Without --run it only counts (nothing changes). Writes through the business's own database (withBusiness), or —
 * when its saved address can't be opened here (DB_CRED_KEY of another server) — the one in DEDUPE_DB_URL.
 */
const resolve = (Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string })._resolveFilename;
(Module as unknown as { _resolveFilename: typeof resolve })._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? path.join(__dirname, "stubs", "server-only.ts") : resolve.call(this, req, ...rest);
};

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const RUN = args.includes("--run");
const PURGE = args.includes("--purge");
const LIMIT = Number(opt("limit") ?? 0) || Infinity;
const CONC = Math.max(1, Number(opt("concurrency") ?? 4));
const BATCH = Math.max(1, Number(opt("batch") ?? 300));

async function main() {
  const businessId = Number(opt("business"));
  if (!businessId) throw new Error("--business <id> is required");
  const direct = process.env.DEDUPE_DB_URL;
  if (direct) { process.env.DATABASE_URL = direct; process.env.DATABASE_DIRECT_URL = direct; }
  const { sql } = await import("drizzle-orm");
  const { getDb } = await import("../src/lib/db/client");
  const { withBusiness } = await import("../src/lib/db/tenant");
  const { duplicateGroups, mergeProductsTx } = await import("../src/lib/services/duplicates");
  const { EXTRA_REFS } = await import("../src/lib/sync/meta");
  const { logEvent } = await import("../src/lib/db/log");

  await withBusiness(direct ? null : businessId, async () => {
    const db = await getDb();
    const [biz] = await db.execute<{ name: string; fy: number | null }>(sql`select name, fy_start_month as fy from businesses where id = ${businessId}`);
    if (!biz) throw new Error(`business ${businessId} not found in its database`);
    const [owner] = await db.execute<{ id: number }>(sql`select id from users where business_id = ${businessId} and deleted_at is null order by id limit 1`);
    console.log(`Business #${businessId} ${biz.name}`);

    // sets: chain every product group (union-find), keep the lowest id of each
    const groups = (await duplicateGroups(db as never, businessId)).filter((g) => g.kind === "product");
    const parent = new Map<number, number>();
    const find = (x: number): number => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
    for (const g of groups) {
      for (const i of g.items) if (!parent.has(i.id)) parent.set(i.id, i.id);
      const ids = g.items.map((i) => i.id);
      for (const id of ids.slice(1)) { const a = find(ids[0]!), b = find(id); if (a !== b) parent.set(Math.max(a, b), Math.min(a, b)); }
    }
    const sets = new Map<number, number[]>();
    for (const id of parent.keys()) { const r = find(id); sets.set(r, [...(sets.get(r) ?? []), id]); }
    const plan = [...sets.values()].map((ids) => ids.sort((a, b) => a - b)).map((ids) => ({ keep: ids[0]!, others: ids.slice(1) }));
    const others = plan.flatMap((p) => p.others);

    // what the others carry: bills / stock history, stock on hand, barcodes that would go
    const ids = `{${others.join(",")}}`; // one array value (a JS array would become a row of thousands of values)
    const [stats] = others.length ? await db.execute<{ used: number; ledger: number; stock: number; barcodes: number }>(sql`
      select (select count(distinct product_id)::int from document_lines where product_id = any(${ids}::bigint[])) as used,
             (select count(distinct product_id)::int from stock_movements where product_id = any(${ids}::bigint[])) as ledger,
             (select count(distinct product_id)::int from stock_levels where product_id = any(${ids}::bigint[]) and qty_on_hand <> 0) as stock,
             (select count(*)::int from variations v where v.product_id = any(${ids}::bigint[]) and v.deleted_at is null and coalesce(btrim(v.barcode), '') <> '') as barcodes`) : [{ used: 0, ledger: 0, stock: 0, barcodes: 0 }];
    console.log(`${groups.length} duplicate groups → ${plan.length} sets; ${plan.length} originals kept, ${others.length} products to ${PURGE ? "delete for good" : "hide"}`);
    console.log(`  of those: ${stats!.used} are on bills/documents (${PURGE ? "lines move to the original" : "lines stay on them"}), ${stats!.ledger} have stock history${PURGE ? " (hidden, not deleted: the stock ledger is append-only)" : ""}, ${stats!.stock} have stock on hand (moves to the original), ${stats!.barcodes} barcodes go with them`);
    if (!RUN) { console.log("Counted only — add --run to merge."); return; }

    const ctx = { businessId, userId: Number(owner?.id ?? 0), fyStartMonth: Number(biz.fy ?? 1) };
    const todo = plan.slice(0, LIMIT === Infinity ? plan.length : LIMIT);
    let removed = 0, deleted = 0;
    const failed: string[] = [];
    const t0 = Date.now();
    const secs = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

    // one by one, through the page's merge (what the bulk path leaves: history, a variation the original lacks)
    const oneByOne = async (pairs: Array<{ keep: number; from: number }>) => {
      let next = 0;
      const worker = async () => {
        for (;;) {
          const p = pairs[next++];
          if (!p) return;
          try {
            const r = await db.transaction((tx) => mergeProductsTx(tx as never, ctx, p.keep, p.from, { purge: PURGE }));
            removed++; if (r.deleted) deleted++;
          } catch (e) { failed.push(`keep #${p.keep} ← #${p.from}: ${(e as Error).message}`); }
          if ((removed + failed.length) % 25 === 0) console.log(`  one by one: ${removed} merged, ${failed.length} failed, ${secs()}`);
        }
      };
      await Promise.all(Array.from({ length: CONC }, worker));
    };

    if (!PURGE) { await oneByOne(todo.flatMap((p) => p.others.map((from) => ({ keep: p.keep, from })))); }
    else {
      // bulk "merge and delete" for products that were never used (no bill lines, no stock history): a few hundred sets
      // per transaction, each reference table moved in one statement — the same result as the page's merge, without a
      // few hundred round trips per product. Anything else falls back to the page's merge.
      const fkRefs = async (target: string) => {
        const rows = await db.execute<{ t: string; c: string }>(sql`
          select cl.relname as t, a.attname as c from pg_constraint k join pg_class cl on cl.oid = k.conrelid join pg_class rc on rc.oid = k.confrelid
          join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
          where k.contype = 'f' and array_length(k.conkey, 1) = 1 and rc.relname = ${target}`);
        const out = rows.map((r) => ({ t: r.t, c: r.c }));
        for (const [t, cols] of Object.entries(EXTRA_REFS)) for (const [c, ref] of Object.entries(cols)) if (ref === target && !out.some((o) => o.t === t && o.c === c)) out.push({ t, c });
        return out.filter((r) => r.t !== "audit_logs" && r.t !== "variations" && !(r.t === "products" && target === "products"));
      };
      const HISTORY = new Set(["document_lines", "stock_movements", "stock_layers", "stock_layer_allocations", "kitchen_ticket_lines"]);
      const uniques = async (t: string, c: string) => (await db.execute<{ cols: string[] }>(sql`
        select array(select a.attname::text from unnest(i.indkey) k join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k) as cols
        from pg_index i join pg_class cl on cl.oid = i.indrelid
        where cl.relname = ${t} and i.indisunique and i.indexprs is null
          and (select attnum from pg_attribute where attrelid = i.indrelid and attname = ${c}) = any(i.indkey)`)).map((r) => r.cols.filter((x) => x !== c));
      const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;
      const plans = async (refs: Array<{ t: string; c: string }>) => Promise.all(refs.map(async (r) => ({ ...r, uq: await uniques(r.t, r.c) })));
      const pRefs = await plans(await fkRefs("products"));
      const vRefs = await plans(await fkRefs("variations"));
      // move what doesn't clash with a row the original already has; the rest goes with the deleted product
      const move = (r: { t: string; c: string; uq: string[][] }, map: string, from: string, to: string) => {
        const clash = r.uq.map((cols) => `not exists (select 1 from ${qi(r.t)} t2 where t2.${qi(r.c)} = m.${to}${cols.map((x) => ` and t2.${qi(x)} is not distinct from t.${qi(x)}`).join("")})`);
        return `update ${qi(r.t)} t set ${qi(r.c)} = m.${to} from ${map} m where t.${qi(r.c)} = m.${from}${clash.map((x) => ` and ${x}`).join("")}`;
      };

      const pairs = todo.flatMap((p) => p.others.map((from) => ({ keep: p.keep, from })));
      const later: Array<{ keep: number; from: number }> = [];
      let next = 0;
      const worker = async () => {
        for (;;) {
          const batch = pairs.slice(next, next += BATCH);
          if (!batch.length) return;
          try {
            const r = await db.transaction(async (tx) => {
              const x = (q: string) => tx.execute(sql.raw(q));
              await x(`create temp table _mp (from_id bigint primary key, into_id bigint not null) on commit drop`);
              await x(`insert into _mp select * from unnest('{${batch.map((b) => b.from).join(",")}}'::bigint[], '{${batch.map((b) => b.keep).join(",")}}'::bigint[])`);
              // used (bill lines, stock history) → the page's merge
              const used = await x(`delete from _mp where exists (select 1 from document_lines d where d.product_id = from_id) or exists (select 1 from stock_movements s where s.product_id = from_id) returning from_id`);
              await x(`create temp table _mv on commit drop as
                select fv.id as from_v, coalesce(
                  case when (select count(*) from variations a where a.product_id = m.from_id and a.deleted_at is null) = 1
                        and (select count(*) from variations b where b.product_id = m.into_id and b.deleted_at is null) = 1
                       then (select b.id from variations b where b.product_id = m.into_id and b.deleted_at is null) end,
                  (select b.id from variations b where b.product_id = m.into_id and b.deleted_at is null and lower(btrim(b.name)) = lower(btrim(fv.name)) order by b.id limit 1)) as into_v
                from _mp m join variations fv on fv.product_id = m.from_id and fv.deleted_at is null`);
              // a variation the original doesn't have → the page's merge (which says so)
              const unpaired = await x(`delete from _mp where from_id in (select v.product_id from _mv join variations v on v.id = _mv.from_v where _mv.into_v is null) returning from_id`);
              await x(`delete from _mv where into_v is null or from_v not in (select v.id from variations v join _mp on v.product_id = _mp.from_id)`);
              await x(`create temp table _av on commit drop as select v.id from variations v join _mp on v.product_id = _mp.from_id`);
              for (const [refs, map, from, to, all] of [[pRefs, "_mp", "from_id", "into_id", "(select from_id from _mp)"], [vRefs, "_mv", "from_v", "into_v", "(select id from _av)"]] as const) {
                for (const r of refs) {
                  try { await tx.transaction((sp) => sp.execute(sql.raw(move(r, map, from, to)))); } catch { /* clashes among the merged ones: they go */ }
                  if (!HISTORY.has(r.t)) await x(`delete from ${qi(r.t)} where ${qi(r.c)} in ${all}`);
                }
              }
              const gone = await x(`with v as (delete from variations where product_id in (select from_id from _mp)) delete from products where id in (select from_id from _mp) returning id, name`);
              const into = new Map(batch.map((b) => [b.from, b.keep]));
              await logEvent(tx, gone.map((g) => ({ businessId, userId: ctx.userId, entity: "product", entityId: Number(g.id), action: "merged_deleted", changes: { into: into.get(Number(g.id)), name: g.name, bulk: true } })) as never);
              return { gone: gone.length, back: [...used, ...unpaired].map((u) => Number(u.from_id)) };
            });
            removed += r.gone; deleted += r.gone;
            for (const id of r.back) later.push({ keep: batch.find((b) => b.from === id)!.keep, from: id });
          } catch (e) {
            failed.push(`batch of ${batch.length} from #${batch[0]!.from}: ${(e as Error).message}${(e as { cause?: Error }).cause ? ` — ${(e as { cause?: Error }).cause!.message}` : ""}`);
          }
          console.log(`  ${Math.min(next, pairs.length)}/${pairs.length} products: ${deleted} deleted, ${later.length} left for one by one, ${failed.length} batches failed, ${secs()}`);
        }
      };
      await Promise.all(Array.from({ length: CONC }, worker));
      if (later.length) { console.log(`${later.length} products need the page's merge one by one…`); await oneByOne(later); }
    }
    console.log(`Done: ${removed} products merged (${deleted} deleted for good, ${removed - deleted} hidden); ${failed.length} failed.`);
    for (const f of failed) console.log("  FAILED", f);
  });
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
