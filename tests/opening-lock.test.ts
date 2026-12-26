import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { deleteLedgerTx, ledgerSchema, saveLedgerTx } from "../src/lib/services/chart-ledger-post";
import { createJournalTx, journalSchema } from "../src/lib/services/journal-post";
import { assertOpeningOpen, signedOpening } from "../src/lib/services/period-lock";
import { paymentAccounts } from "../src/lib/crud/configs";
import { PERMISSIONS } from "../src/lib/auth/permissions";

/** Lock books also freezes opening balances and the group of a ledger the locked period uses. Rolled back. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const LOCKED = /Books are locked/;

async function inRollback(fn: (tx: Tx, session: Session, lock: (until: string | null) => Promise<unknown>) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (t) => {
      const tx = t as unknown as Tx;
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
      const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, business.id) }))!;
      const session = { user, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [] } as unknown as Session;
      const lock = (until: string | null) => tx.execute(sql`update businesses set books_locked_until = ${until}::date where id = ${business.id}`);
      await lock(null);
      await fn(tx, session, lock);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const ledger = (v: Record<string, unknown>) => ledgerSchema.parse({ id: null, name: `T-open-${Math.floor(Math.random() * 1e9)}`, groupKey: "capital", openingBalance: 0, openingDc: "cr", note: null, ...v });

run("period lock: opening balances", () => {
  it("a chart ledger's opening balance is frozen while books are locked", { timeout: 30000 }, async () => {
    await inRollback(async (tx, session, lock) => {
      const input = ledger({ openingBalance: 500 });
      const { id } = await saveLedgerTx(tx, session, input);
      await lock(day(-5));
      await expect(saveLedgerTx(tx, session, { ...input, id, openingBalance: 600 })).rejects.toThrow(LOCKED);
      await expect(saveLedgerTx(tx, session, { ...input, id, openingDc: "dr" })).rejects.toThrow(LOCKED);
      await expect(saveLedgerTx(tx, session, { ...input, id, groupKey: "indirect_exp" })).rejects.toThrow(LOCKED);
      await expect(deleteLedgerTx(tx, session, id)).rejects.toThrow(LOCKED);
      await expect(saveLedgerTx(tx, session, ledger({ openingBalance: 1 }))).rejects.toThrow(LOCKED);
      await saveLedgerTx(tx, session, { ...input, id, name: `${input.name} renamed`, note: "same balance" });
      await saveLedgerTx(tx, session, ledger({}));
      await lock(null);
      await saveLedgerTx(tx, session, { ...input, id, openingBalance: 600, groupKey: "reserves" });
      await deleteLedgerTx(tx, session, id);
    });
  });

  it("a ledger's group is frozen only when the locked period has an entry on it", { timeout: 30000 }, async () => {
    await inRollback(async (tx, session, lock) => {
      const a = ledger({}), b = ledger({ groupKey: "fixed_assets" });
      const { id: A } = await saveLedgerTx(tx, session, a);
      const { id: B } = await saveLedgerTx(tx, session, b);
      await createJournalTx(tx, session, journalSchema.parse({ date: day(-10), locationId: null, rows: [{ drKey: `ledger:${B}`, crKey: `ledger:${A}`, amount: 100 }] }));
      await lock(day(-5));
      await expect(saveLedgerTx(tx, session, { ...a, id: A, groupKey: "loans_liab" })).rejects.toThrow(LOCKED);
      await lock(day(-15)); // the journal is after the lock: still open
      await saveLedgerTx(tx, session, { ...a, id: A, groupKey: "loans_liab" });
    });
  });

  it("payment accounts and contacts use the same check", { timeout: 30000 }, async () => {
    await inRollback(async (tx, session, lock) => {
      const bid = session.business!.id;
      const [acc] = await tx.insert(schema.paymentAccounts).values({ businessId: bid, name: "T-open bank", openingBalance: "250" }).returning({ id: schema.paymentAccounts.id });
      const update = (openingBalance: number) => paymentAccounts.guardUpdate!(tx as never, session, acc!.id, { openingBalance });
      await update(300);
      await lock(day(-5));
      await update(250);
      await expect(update(300)).rejects.toThrow(LOCKED);
      await expect(paymentAccounts.guardInsert!(tx as never, session, { openingBalance: 10 })).rejects.toThrow(LOCKED);
      await paymentAccounts.guardInsert!(tx as never, session, { openingBalance: 0 });
      // a contact: 100 they owe us → 100 we owe them is a change; 0 either way is not
      await expect(assertOpeningOpen(tx, bid, signedOpening("100.0000"), signedOpening(100, true))).rejects.toThrow(LOCKED);
      await assertOpeningOpen(tx, bid, signedOpening("0.0000"), signedOpening(0, true));
    });
  });
});
