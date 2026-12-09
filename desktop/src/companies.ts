import { app } from "electron";
import { rmSync } from "node:fs";
import type { Standing } from "./company-check-core";
import { companyDb, companyDir, newCompany, readRegistry, sameBusiness, writeRegistry, type Company, type Registry } from "./companies-core";

/**
 * docs/39 — the company open on this PC, and where its files are. Every per-company file (licence, secrets, settings,
 * backups, the app server's files) asks `dataDir()`; the app-wide ones (companies.json, logs, this PC's device id,
 * the PostgreSQL data) stay in the app-data folder.
 */
const base = () => app.getPath("userData");
let reg: Registry | null = null;

export const registry = (): Registry => (reg ??= readRegistry(base()));
function save() { writeRegistry(base(), registry()); }

export const current = (): Company => { const r = registry(); return r.companies.find((c) => c.id === r.current) ?? r.companies[0]!; };
/** The open company's own folder. */
export const dataDir = () => companyDir(base(), current());
/** Any company's own folder, and its database (the company just closed is backed up after the next one opens). */
export const folderOf = (c: Company) => companyDir(base(), c);
export const dbOf = (c: Company) => companyDb(c);
/** The open company's database in this PC's PostgreSQL. */
export const dbName = () => companyDb(current());
export const companies = () => registry().companies;

/** Open another company next (the caller stops the open one first). */
export function setCurrent(id: string) {
  const r = registry();
  const c = r.companies.find((x) => x.id === id);
  if (!c) throw new Error("No such company on this PC");
  r.current = id;
  c.lastOpenedAt = Date.now();
  save();
}

/** A new company, opened next; it is set up through the usual first start (welcome → activation → setup). */
export function addCompany(): Company {
  const r = registry();
  const c = newCompany(base(), r);
  r.companies.push(c);
  save();
  return c;
}

/** A company that was never set up (the new one, left without choosing): forgotten, its empty folder removed. */
export function dropIfNotSetUp(id: string, setUp: boolean) {
  const r = registry();
  const c = r.companies.find((x) => x.id === id);
  if (!c || c.legacy || setUp || r.companies.length < 2) return false;
  r.companies = r.companies.filter((x) => x.id !== id);
  if (r.current === id) r.current = r.companies[0]!.id;
  save();
  rmSync(companyDir(base(), c), { recursive: true, force: true });
  return true;
}

/** What the open company is, learned at start (its licence, or how it is used): shown in the menu and the list. */
export function describe(v: Partial<Pick<Company, "name" | "bid" | "country">>) {
  const c = current();
  let changed = false;
  for (const k of ["name", "bid", "country"] as const) if (v[k] !== undefined && v[k] !== c[k]) { (c as Record<string, unknown>)[k] = v[k]; changed = true; }
  if (changed) save();
}

/** Another company here with the same business (activated twice on this PC). */
export const twin = (bid: number | null) => sameBusiness(registry(), current().id, bid);

export function setAskAtStart(on: boolean) { registry().askAtStart = on; save(); }
export function rename(id: string, name: string) {
  const c = registry().companies.find((x) => x.id === id);
  if (!c || !name.trim()) return;
  c.name = name.trim().slice(0, 80); save();
}

/** Printers belong to the PC: the same for every company. */
export const printers = () => { const r = registry(); return { receiptPrinter: r.receiptPrinter, documentPrinter: r.documentPrinter }; };
export function savePrinters(p: { receiptPrinter: string | null; documentPrinter: string | null }) {
  const r = registry();
  if (r.receiptPrinter === p.receiptPrinter && r.documentPrinter === p.documentPrinter) return;
  r.receiptPrinter = p.receiptPrinter; r.documentPrinter = p.documentPrinter; save();
}

/** docs/39 §12: the open company's standing from its licence, and (when it came from Quikpair just now) the check time. */
export function noteStanding(st: Standing | null, checked: boolean) {
  const c = current();
  if (JSON.stringify(c.standing ?? null) === JSON.stringify(st) && !checked) return;
  c.standing = st;
  if (checked) c.checkedAt = Date.now();
  save();
}
