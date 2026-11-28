import type postgres from "postgres";

/**
 * A time limit on every query the app sends (deploy/vps/PERFORMANCE.md, 2026-11-28).
 *
 * Supabase's transaction pooler (port 6543) can leave a query waiting forever: the database shows it "active, waiting
 * for the client" and postgres.js waits for an answer that never comes. The database's own statement_timeout doesn't
 * fire while it waits for the client, so each stuck query held one of the 5 pool connections for good. Once all 5
 * were held, every signed-in page hung while /api/health still answered.
 *
 * So the app gives up on its side: a query (or one statement inside a transaction) that hasn't answered in
 * DB_QUERY_TIMEOUT_MS fails with DbStallError, and `onStall` lets client.ts throw that pool away and open a new one.
 * The page shows an error instead of hanging, and the next request gets working connections.
 * DB_QUERY_TIMEOUT_MS=0 turns the limit off.
 */
export const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

export function queryTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env.DB_QUERY_TIMEOUT_MS);
  return Number.isFinite(v) && v >= 0 && env.DB_QUERY_TIMEOUT_MS !== undefined && env.DB_QUERY_TIMEOUT_MS !== "" ? v : DEFAULT_QUERY_TIMEOUT_MS;
}

export class DbStallError extends Error {
  constructor(ms: number) {
    super(`The database didn't answer within ${Math.round(ms / 1000)} s`);
    this.name = "DbStallError";
  }
}

type Sql = postgres.Sql<Record<string, never>>;
type Opts = { ms: number; onStall: () => void };

/** Wait for `p`, but no longer than ms. */
function limited<T>(p: PromiseLike<T>, { ms, onStall }: Opts): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DbStallError(ms));
      try { onStall(); } catch { /* the stall is already reported */ }
    }, ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/** A postgres.js query runs when it is awaited; the limit starts then. `.values()` / `.raw()` give back a limited query too. */
function limitQuery<Q extends object>(q: Q, o: Opts): Q {
  return new Proxy(q, {
    get(t, k) {
      if (k === "then") return (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => limited(t as unknown as PromiseLike<unknown>, o).then(res, rej);
      if (k === "catch") return (rej?: (e: unknown) => unknown) => limited(t as unknown as PromiseLike<unknown>, o).catch(rej);
      if (k === "finally") return (f?: () => void) => limited(t as unknown as PromiseLike<unknown>, o).finally(f);
      const v = Reflect.get(t, k, t);
      if (k === "values" || k === "raw") return (...a: unknown[]) => limitQuery((v as (...x: unknown[]) => object).apply(t, a), o);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

/** Run `begin` / `savepoint` with the transaction's own client limited too (the callback is the last argument). */
function wrapCallbackArg(args: unknown[], o: Opts): unknown[] {
  const i = args.length - 1;
  const fn = args[i];
  if (typeof fn !== "function") return args;
  const copy = args.slice();
  copy[i] = (tx: Sql) => (fn as (tx: Sql) => unknown)(limitSql(tx, o));
  return copy;
}

/**
 * The same client, with a time limit on every statement Drizzle sends (`unsafe`, inside `begin` and `savepoint`
 * too). A whole transaction isn't limited, only each statement in it, so a long save made of quick statements is fine.
 */
export function limitSql<S extends object>(sql: S, o: Opts): S {
  if (!o.ms) return sql;
  return new Proxy(sql, {
    get(t, k) {
      const v = Reflect.get(t, k, t);
      if (typeof v !== "function") return v;
      if (k === "unsafe") return (...a: unknown[]) => limitQuery((v as (...x: unknown[]) => object).apply(t, a), o);
      if (k === "begin" || k === "savepoint") return (...a: unknown[]) => (v as (...x: unknown[]) => unknown).apply(t, wrapCallbackArg(a, o));
      return v.bind(t);
    },
    // tagged-template calls (sql`…`) pass through untouched: they also build fragments postgres.js checks by type
  });
}
