import { defineConfig } from "vitest/config";
import path from "node:path";
import { resolveTestDbUrl } from "./tests/support/test-db";

// setup-db.ts: DB suites use TEST_DATABASE_URL only (never the live DATABASE_URL from .env.local).
// STOCK_SELF_CHECK: every stock engine call re-checks level = Σ ledger = Σ batches for what it moved (stock.ts selfCheck).
// "server-only" is a Next.js build marker; tests load services directly, so it resolves to the same no-op stub the CLI probes use.
// retry: DB test files run in parallel on one test database (business 1), so two of them can deadlock on
// number_sequences / businesses rows, or race in CREATE DATABASE. A test that failed that way runs again (twice at most);
// any other failure — a wrong value, a real SQL error twice in a row — still fails.
// projects: some suites run after the rest (groupOrder 1), one file at a time:
// - the sync suites wait until every older transaction on the server has finished before a change goes out, so they time
//   out while the other DB suites hold long transactions;
// - the tax / e-invoice suites lock all of business 1's number sequences and then its row for one long transaction
//   (they switch its country and tax system); next to suites that change the business row first and number a bill
//   later, that order deadlocks — retried or not, as long as the other transaction runs.
const db = resolveTestDbUrl();
if (db.problem) console.warn(db.problem);
const SYNC = ["tests/sync-*.test.ts", "tests/tablet-sync*.test.ts",
  "tests/zatca-*.test.ts", "tests/vat-db.test.ts", "tests/uae-vat-db.test.ts", "tests/uae-asp-db.test.ts", "tests/gstr-db.test.ts",
  "tests/einvoice-db.test.ts", "tests/print-templates-db.test.ts"];
export default defineConfig({
  test: {
    env: { STOCK_SELF_CHECK: "1" },
    setupFiles: ["tests/setup-db.ts"],
    retry: { count: 2, delay: 500, condition: /deadlock detected|Failed query|pg_database_datname_index/ },
    projects: [
      { extends: true, test: { name: "main", include: ["tests/**/*.test.ts"], exclude: SYNC, sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: "serial", include: SYNC, fileParallelism: false, sequence: { groupOrder: 1 } } },
    ],
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src"), "server-only": path.resolve(__dirname, "scripts/stubs/server-only.ts") } },
});
