/**
 * The printers of this PC, as the app's pages see them (window.desktop.printers, docs/18 "Silent printing"). Pure — no
 * Electron — so the checks are tested from the web app's tests.
 */
export type PrinterKind = "receipt" | "document";
export type PrinterInfo = { name: string; displayName?: string };
export type PrinterState = { receipt: string | null; document: string | null; printers: Array<{ name: string; label: string }> };

export const isKind = (v: unknown): v is PrinterKind => v === "receipt" || v === "document";
export const printerState = (chosen: { receipt: string | null; document: string | null }, installed: PrinterInfo[]): PrinterState =>
  ({ ...chosen, printers: installed.map((p) => ({ name: p.name, label: p.displayName || p.name })) });

/** A page may choose "ask every time" (null) or a printer this PC has. undefined = refused. */
export const cleanChoice = (name: unknown, installed: PrinterInfo[]): string | null | undefined =>
  name === null ? null : typeof name === "string" && installed.some((p) => p.name === name) ? name : undefined;

const gone = (name: string) => `The printer "${name}" is not on this computer any more. Choose another under Printer for this counter.`;
/** Why the chosen printer can't be used, before anything is sent to it; null = go ahead. An empty list means the system didn't say. */
export const missingPrinter = (chosen: string | null, installed: PrinterInfo[]): string | null =>
  chosen && installed.length && !installed.some((p) => p.name === chosen) ? gone(chosen) : null;

/** Electron's reason → words for the counter. */
export const printError = (chosen: string | null, error: string | undefined): string =>
  !chosen || /cancel/i.test(error ?? "") ? error || "Print cancelled" : /deviceName/i.test(error ?? "") ? gone(chosen) : `"${chosen}" did not print${error ? ` (${error})` : ""}. Check that it is on and connected.`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** The test page: English and Arabic, and a box that must reach both edges. */
export const testPageHtml = (kind: PrinterKind, name: string): string => `<!doctype html><meta charset="utf-8"><title>Test print</title>
<style>@page{${kind === "receipt" ? "size:80mm auto;margin:3mm" : "size:A4;margin:15mm"}}body{margin:0;${kind === "receipt" ? "width:72mm;" : ""}font:14px Arial,sans-serif;color:#000;text-align:center}h1{font-size:22px;margin:4px 0}p{margin:4px 0}div{border:2px solid #000;padding:8px;margin:8px 0}</style>
<h1>Test print</h1><h1 dir="rtl">طباعة تجريبية</h1><p>${esc(name)}</p><div>This box must be complete</div>`;
