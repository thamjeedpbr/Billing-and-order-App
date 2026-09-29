import { defineConfig } from "vitest/config";
import path from "node:path";
import { resolveTestDbUrl } from "./tests/support/test-db";

// setup-db.ts: DB suites use TEST_DATABASE_URL only (never the live DATABASE_URL from .env.local).
// STOCK_SELF_CHECK: every stock engine call re-checks level = Σ ledger = Σ batches for what it moved (stock.ts selfCheck).
// "server-only" is a Next.js build marker; tests load services directly, so it resolves to the same no-op stub the CLI probes use.
const db = resolveTestDbUrl();
if (db.problem) console.warn(db.problem);
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], env: { STOCK_SELF_CHECK: "1" }, setupFiles: ["tests/setup-db.ts"] }, resolve: { alias: { "@": path.resolve(__dirname, "src"), "server-only": path.resolve(__dirname, "scripts/stubs/server-only.ts") } } });
