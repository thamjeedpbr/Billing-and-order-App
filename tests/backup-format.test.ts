import { describe, expect, it } from "vitest";
import { compareCounts, decryptBackup, encryptBackup, isEncryptedBackup, readBackup, sha256Hex } from "@/lib/files/backup-format";

/** docs/31 §A2 — the backup file read back, and its encryption. */
async function gzip(text: string): Promise<Uint8Array> {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(s).arrayBuffer());
}
const header = (tables: string[]) => JSON.stringify({ format: "billing-backup/1", at: "2026-11-28T00:00:00Z", business: 7, tables }) + "\n";

describe("backup file (docs/31 §A2)", () => {
  it("counts each table's rows, including empty tables and escaped new lines", async () => {
    const gz = await gzip(header(["contacts", "documents", "permissions"]) + "\\TABLE contacts\n1\tAsha\n2\tRavi\\nline two\n\\.\n\\TABLE documents\n\\.\n\\TABLE permissions\n1\tsales.view\n\\.\n");
    const r = await readBackup(gz);
    expect(r.business).toBe(7);
    expect(r.counts).toEqual({ contacts: 2, documents: 0, permissions: 1 });
  });

  it("refuses a file cut short, a missing table, or something else", async () => {
    await expect(readBackup(await gzip(header(["contacts"]) + "\\TABLE contacts\n1\tAsha\n"))).rejects.toThrow(/stops inside the table contacts/);
    await expect(readBackup(await gzip(header(["contacts", "documents"]) + "\\TABLE contacts\n\\.\n"))).rejects.toThrow(/1 table\(s\) missing/);
    await expect(readBackup(await gzip('{"format":"other"}\n'))).rejects.toThrow(/Not a backup file/);
    await expect(readBackup(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/Damaged backup/);
  });

  it("encrypts and opens with the passphrase; a wrong one is refused", async () => {
    const gz = await gzip(header(["contacts"]) + "\\TABLE contacts\n1\tAsha\n\\.\n");
    const enc = await encryptBackup(gz, "correct horse battery");
    expect(isEncryptedBackup(enc)).toBe(true);
    expect(isEncryptedBackup(gz)).toBe(false);
    expect(await sha256Hex(await decryptBackup(enc, "correct horse battery"))).toBe(await sha256Hex(gz));
    await expect(decryptBackup(enc, "wrong passphrase!")).rejects.toThrow("Wrong passphrase, or the file is damaged");
    // the same file twice is two different ciphertexts (fresh salt and iv)
    expect(await sha256Hex(await encryptBackup(gz, "correct horse battery"))).not.toBe(await sha256Hex(enc));
  });

  it("compares a check with what the copy held when it was made", () => {
    expect(compareCounts({ a: 2, b: 0 }, { a: 2, b: 0 }).ok).toBe(true);
    const bad = compareCounts({ a: 2, b: 0 }, { a: 1, b: 0 });
    expect(bad.ok).toBe(false);
    expect(bad.note).toContain("a: 2 then, 1 now");
    expect(compareCounts(null, { a: 3 }).note).toContain("3 rows");
  });
});
