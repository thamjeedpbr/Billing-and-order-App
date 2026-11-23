import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Log lines wait for their transaction (docs/29 §3). Every Drizzle client from client.ts has its `transaction()`
 * wrapped: while it runs, a frame collects the lines logEvent() is given for that transaction (or a savepoint inside
 * it), and once it has committed they are written out (lib/db/log.ts flushLogs). A rollback, or a savepoint that rolls
 * back, drops its lines, so a save that failed logs nothing.
 *
 * A transaction started inside another one (a second database) hands its lines to the outermost frame: they are
 * written once the outermost one is done (even if it fails: the inner one did commit), and no lookup runs while an
 * outer transaction still holds a connection (on Cloudflare Workers each database has one connection per request).
 */
export type LogRow = {
  businessId: number;
  userId?: number | null;
  entity: string;
  entityId: number;
  action: string;
  changes?: unknown;
  ip?: string | null;
  createdAt?: Date;
};
/** business: that business's log · platform: the platform log (super admin, platform events) · both */
export type LogTo = "business" | "platform" | "both";
/** A line and the database its transaction ran on (where it goes when there is no log database). */
export type PendingLog = { row: LogRow & { createdAt: Date }; to: LogTo; db: unknown };

// rows: this transaction's own lines · carried: lines of inner transactions on other databases that already committed
type Frame = { db: unknown; txs: WeakSet<object>; rows: PendingLog[]; carried: PendingLog[]; parent: Frame | null };
const frames = new AsyncLocalStorage<Frame>();

type TxFn = (tx: object) => Promise<unknown>;
type HasTransaction = { transaction: (fn: TxFn, config?: unknown) => Promise<unknown> };

/** The frame `tx` belongs to (this transaction or one around it), or null when it is not inside a wrapped one. */
export function frameOf(tx: object): { push: (p: PendingLog) => void; db: unknown } | null {
  for (let f = frames.getStore() ?? null; f; f = f.parent) {
    if (f.txs.has(tx)) {
      const frame = f;
      return { push: (p) => frame.rows.push(p), db: frame.db };
    }
  }
  return null;
}

// savepoints: tx.transaction() — lines added inside one are dropped if it rolls back
function track(frame: Frame, tx: object) {
  frame.txs.add(tx);
  const t = tx as unknown as HasTransaction;
  if (typeof t.transaction !== "function") return;
  const orig = t.transaction.bind(t);
  t.transaction = async (fn, config) => {
    const mark = frame.rows.length;
    try {
      return await orig(async (inner) => { track(frame, inner); return fn(inner); }, config);
    } catch (e) {
      frame.rows.length = mark;
      throw e;
    }
  };
}

/** Wrap a Drizzle client so its transactions collect log lines and write them once committed. */
export function withLogFrames<T>(db: T): T {
  const d = db as unknown as HasTransaction;
  const orig = d.transaction.bind(d);
  d.transaction = async (fn, config) => {
    const parent = frames.getStore() ?? null;
    const frame: Frame = { db, txs: new WeakSet(), rows: [], carried: [], parent };
    let root = parent;
    while (root?.parent) root = root.parent;
    const done = async (lines: PendingLog[]) => {
      if (!lines.length) return;
      if (root) root.carried.push(...lines); // written when the outermost transaction is done
      else await (await import("./log")).flushLogs(lines);
    };
    let result: unknown;
    try {
      result = await frames.run(frame, () => orig(async (tx) => { track(frame, tx); return fn(tx); }, config));
    } catch (e) {
      await done(frame.carried);
      throw e;
    }
    await done([...frame.carried, ...frame.rows]);
    return result;
  };
  return db;
}
