import Decimal from "decimal.js";

type Pay = { id: number; kind: "advance" | "payment" | "refund"; amount: string; at: string };

/**
 * The payments on a receipt that covers one or more jobs (a batch), oldest first, each listed once. A job shows an advance
 * taken on it in full, and another job's advance only by the part used on its own bill: with both jobs on the receipt the
 * advance already says it all. One payment set on several of the bills shows with its parts added up.
 */
export function receiptPayments<P extends Pay>(jobs: Array<{ payments: P[] }>): P[] {
  const rows = jobs.flatMap((j) => j.payments);
  const advances = new Set(rows.filter((p) => p.kind === "advance").map((p) => p.id));
  const out = new Map<string, P>();
  for (const p of rows) {
    if (p.kind === "payment" && advances.has(p.id)) continue;
    const key = `${p.kind}${p.id}`, had = out.get(key);
    if (!had) out.set(key, p);
    else if (p.kind === "payment") out.set(key, { ...had, amount: new Decimal(had.amount).plus(p.amount).toFixed(2) });
  }
  return [...out.values()].sort((a, z) => a.at.localeCompare(z.at));
}
