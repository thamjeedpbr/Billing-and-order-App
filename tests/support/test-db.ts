import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";

/**
 * The only database the tests may use: TEST_DATABASE_URL (shell, .env.local or .env) — never the app's DATABASE_URL,
 * which is the live database. Returns "" (DB suites skip) when unset or when it equals the app database.
 * Build one: an empty Postgres database, then `pnpm db:migrate && pnpm db:seed` with DATABASE_URL pointing at it.
 */
export function resolveTestDbUrl(): { url: string; problem: string | null } {
  const files = [".env.local", ".env"].filter((f) => existsSync(f)).map((f) => parse(readFileSync(f)));
  const fromFiles = (k: string) => files.find((f) => f[k])?.[k];
  const url = process.env.TEST_DATABASE_URL || fromFiles("TEST_DATABASE_URL") || "";
  if (!url) return { url: "", problem: "DB tests skipped: set TEST_DATABASE_URL to a disposable database (never the live one)" };
  const app = [process.env.DATABASE_URL, process.env.DATABASE_DIRECT_URL, fromFiles("DATABASE_URL"), fromFiles("DATABASE_DIRECT_URL")];
  if (app.includes(url)) return { url: "", problem: "DB tests skipped: TEST_DATABASE_URL is the app database — refusing to run tests against it" };
  return { url, problem: null };
}
