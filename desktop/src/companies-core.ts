import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Standing } from "./company-check-core";

/**
 * docs/39 — the companies kept on this PC (companies.json in the app-data folder). No Electron here, so it can be
 * tested on its own (tests/desktop-companies.test.ts); companies.ts gives it the app-data folder.
 *
 * - Company #1 of an install from before this is "legacy": its files stay where they always were (licence.txt,
 *   secrets.bin, config.json, backups/, files/ in the app-data folder; the database "postgres"). Nothing is moved.
 * - Every company added later lives in companies/<id>/ and has the database co_<id> in the same PostgreSQL.
 * - One company is open at a time (`current`).
 */
export type Company = {
  id: string;
  /** what the menu shows: the business name from its licence, or what it is used for until it has one */
  name: string;
  /** the licence's business id (one business is added once) and country */
  bid: number | null;
  country: string | null;
  addedAt: number;
  lastOpenedAt: number | null;
  legacy?: boolean;
  /** docs/39 §12: what its licence said when it was last open — plan, valid until, read-only — and the last good check with Quikpair */
  standing?: Standing | null;
  checkedAt?: number | null;
};
export type Registry = {
  v: 1;
  companies: Company[];
  current: string;
  /** "Ask which company" when the app starts (else the last one opens) */
  askAtStart: boolean;
  /** printers belong to the PC, not to a company */
  receiptPrinter?: string | null;
  documentPrinter?: string | null;
};

export const ID_RE = /^c[0-9]{1,6}$/;
const file = (base: string) => path.join(base, "companies.json");

/** The list; an install from before has one company: the legacy one, open. */
export function readRegistry(base: string): Registry {
  try {
    const r = JSON.parse(readFileSync(file(base), "utf8")) as Registry;
    if (r?.v === 1 && Array.isArray(r.companies) && r.companies.length && r.companies.every((c) => ID_RE.test(c.id))) {
      if (!r.companies.some((c) => c.id === r.current)) r.current = r.companies[0]!.id;
      return r;
    }
  } catch { /* none yet (or unreadable): start the list below */ }
  return { v: 1, companies: [{ id: "c1", name: "This PC's company", bid: null, country: null, addedAt: Date.now(), lastOpenedAt: null, legacy: true }], current: "c1", askAtStart: false };
}

export function writeRegistry(base: string, r: Registry) {
  mkdirSync(base, { recursive: true });
  const f = file(base);
  writeFileSync(`${f}.tmp`, JSON.stringify(r, null, 2));
  renameSync(`${f}.tmp`, f); // never half a file, even if the PC loses power
}

/** A company's own folder: the app-data folder itself for the legacy one. */
export const companyDir = (base: string, c: Pick<Company, "id" | "legacy">) => (c.legacy ? base : path.join(base, "companies", c.id));
/** Its database in this PC's PostgreSQL. */
export const companyDb = (c: Pick<Company, "id" | "legacy">) => (c.legacy ? "postgres" : `co_${c.id}`);

/** A new company (not set up yet): its folder is made, the list is not saved here. */
export function newCompany(base: string, r: Registry, now = Date.now()): Company {
  const n = Math.max(0, ...r.companies.map((c) => Number(c.id.slice(1)))) + 1;
  let id = `c${n}`;
  // a folder left from a company removed by hand is never reused
  for (let k = n; existsSync(path.join(base, "companies", id)); k++) id = `c${k + 1}`;
  const c: Company = { id, name: "New company", bid: null, country: null, addedAt: now, lastOpenedAt: null };
  mkdirSync(companyDir(base, c), { recursive: true });
  return c;
}

/** Another company on this PC already has this business (activated twice): that one. */
export const sameBusiness = (r: Registry, id: string, bid: number | null) => (bid == null ? null : r.companies.find((c) => c.id !== id && c.bid === bid) ?? null);

/** The database name is used in SQL: only ever co_<digits> or postgres. */
export const safeDbName = (name: string) => /^(postgres|co_c[0-9]{1,6})$/.test(name);
