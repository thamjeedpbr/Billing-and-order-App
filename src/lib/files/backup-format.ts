/**
 * docs/31 §A2 — the backup file, without a database: encryption with a passphrase, and reading a .backup.gz back to
 * count its rows. Pure Web Crypto / streams, so the Worker, Node, the tests and the desktop shell all run it.
 *
 * File format (docs/20 §6): one JSON header line ({format: "billing-backup/1", tables: […]}), then per table
 * `\TABLE <name>`, its rows in COPY text format (one line each: COPY escapes new lines and backslashes, so a row can
 * never be the `\.` that closes the table), then `\.`. All of it gzipped.
 *
 * Encrypted file: "QPBK1\n" · salt (16) · iv (12) · AES-256-GCM of the .gz. Key = PBKDF2-SHA-256(passphrase, salt,
 * 100 000 rounds — the most Cloudflare Workers allows).
 */
const MAGIC = new TextEncoder().encode("QPBK1\n");
const ROUNDS = 100_000;
export const BACKUP_FORMAT = "billing-backup/1";

const asBuffer = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

async function keyOf(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: asBuffer(salt), iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export function isEncryptedBackup(data: Uint8Array): boolean {
  return data.length > MAGIC.length && MAGIC.every((b, i) => data[i] === b);
}

export async function encryptBackup(data: Uint8Array, passphrase: string): Promise<Uint8Array> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyOf(passphrase, salt), asBuffer(data)));
  const out = new Uint8Array(MAGIC.length + 28 + enc.length);
  out.set(MAGIC, 0); out.set(salt, MAGIC.length); out.set(iv, MAGIC.length + 16); out.set(enc, MAGIC.length + 28);
  return out;
}

/** Throws "Wrong passphrase, or the file is damaged" when it can't be opened. */
export async function decryptBackup(data: Uint8Array, passphrase: string): Promise<Uint8Array> {
  if (!isEncryptedBackup(data)) throw new Error("This backup isn't encrypted");
  const o = MAGIC.length;
  try {
    const key = await keyOf(passphrase, data.slice(o, o + 16));
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(o + 16, o + 28) }, key, asBuffer(data.slice(o + 28))));
  } catch {
    throw new Error("Wrong passphrase, or the file is damaged");
  }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", asBuffer(data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type BackupContents = { format: string; business: number | null; at: string | null; tables: string[]; counts: Record<string, number> };

/**
 * Read a .backup.gz through and count each table's rows. Throws when the file is cut short or isn't a backup: a table
 * the header names but the file lacks, a table not closed with `\.`, or a damaged gzip.
 */
export async function readBackup(gz: Uint8Array): Promise<BackupContents> {
  const text = new Blob([asBuffer(gz)]).stream().pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>);
  let header: { format?: string; business?: number; at?: string; tables?: string[] } | null = null;
  const counts: Record<string, number> = {};
  let table: string | null = null;
  let rest = "";
  const line = (l: string) => {
    if (header === null) {
      try { header = JSON.parse(l); } catch { throw new Error("Not a backup file (no header)"); }
      if (header?.format !== BACKUP_FORMAT) throw new Error(`Not a backup file (format ${String(header?.format)})`);
      return;
    }
    if (table === null) {
      if (!l.startsWith("\\TABLE ")) { if (l === "") return; throw new Error("Damaged backup: rows outside a table"); }
      table = l.slice(7);
      counts[table] = 0;
      return;
    }
    if (l === "\\.") { table = null; return; }
    counts[table]!++;
  };
  try {
    for await (const chunk of text as unknown as AsyncIterable<string>) {
      rest += chunk;
      let i: number;
      while ((i = rest.indexOf("\n")) >= 0) { line(rest.slice(0, i)); rest = rest.slice(i + 1); }
    }
  } catch (e) {
    if (e instanceof Error && /backup/i.test(e.message)) throw e;
    throw new Error(`Damaged backup: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (rest) line(rest);
  const h = header as { format?: string; business?: number; at?: string; tables?: string[] } | null;
  if (!h) throw new Error("Empty backup file");
  if (table !== null) throw new Error(`Damaged backup: it stops inside the table ${table}`);
  const missing = (h.tables ?? []).filter((t) => !(t in counts));
  if (missing.length) throw new Error(`Damaged backup: ${missing.length} table(s) missing, e.g. ${missing[0]}`);
  return { format: h.format!, business: h.business ?? null, at: h.at ?? null, tables: h.tables ?? Object.keys(counts), counts };
}

/** What a check found: the same rows as when the backup was made, table by table. */
export function compareCounts(made: Record<string, number> | null | undefined, now: Record<string, number>): { ok: boolean; note: string } {
  const tables = Object.keys(now).length;
  const rows = Object.values(now).reduce((a, b) => a + b, 0);
  if (!made) return { ok: true, note: `Opened and read: ${tables} tables, ${rows.toLocaleString("en-IN")} rows` };
  const diff = [...new Set([...Object.keys(made), ...Object.keys(now)])].filter((t) => (made[t] ?? -1) !== (now[t] ?? -1));
  if (diff.length) return { ok: false, note: `${diff.length} table(s) differ from when it was made, e.g. ${diff[0]}: ${made[diff[0]!] ?? "none"} then, ${now[diff[0]!] ?? "none"} now` };
  return { ok: true, note: `Opened and read: ${tables} tables, ${rows.toLocaleString("en-IN")} rows — the same as when it was made` };
}
