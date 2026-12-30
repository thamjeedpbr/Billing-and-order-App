/** Small CSV helpers (pure). `parseCsv`: quotes, escaped quotes, commas / tabs / semicolons, CRLF, a leading BOM. */
export function parseCsv(input: string, keepBlank = false): string[][] {
  const text = input.replace(/^﻿/, "");
  const first = text.split("\n")[0] ?? "";
  const sep = first.includes("\t") ? "\t" : first.split(";").length > first.split(",").length ? ";" : ",";
  const rows: string[][] = []; let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return keepBlank ? rows : rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const esc = (v: unknown) => { const t = v == null ? "" : String(v); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
export function toCsv(rows: unknown[][]): string { return rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n"; }
