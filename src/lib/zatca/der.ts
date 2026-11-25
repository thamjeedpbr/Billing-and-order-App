/**
 * Just enough ASN.1 DER for ZATCA Phase 2 (docs/modules/tax-and-invoice-templates.md §ZATCA): building the CSR and
 * reading the CSID certificate ZATCA returns. Workers have no OpenSSL, so both are done by hand here. Pure, no I/O.
 */
export type Der = Uint8Array;

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

function len(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const b: number[] = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Uint8Array.of(0x80 | b.length, ...b);
}

export const tlv = (tag: number, body: Uint8Array): Der => concat([Uint8Array.of(tag), len(body.length), body]);
export const seq = (...items: Der[]) => tlv(0x30, concat(items));
export const set = (...items: Der[]) => tlv(0x31, concat(items));
/** [n] context-specific, constructed. */
export const ctx = (n: number, ...items: Der[]) => tlv(0xa0 | n, concat(items));
export const utf8 = (s: string) => tlv(0x0c, new TextEncoder().encode(s));
export const printable = (s: string) => tlv(0x13, new TextEncoder().encode(s));
export const octets = (b: Uint8Array) => tlv(0x04, b);
export const bits = (b: Uint8Array) => tlv(0x03, concat([Uint8Array.of(0), b]));
export const int = (n: number) => tlv(0x02, Uint8Array.of(n));

export function oid(dotted: string): Der {
  const p = dotted.split(".").map(Number);
  const out: number[] = [40 * p[0]! + p[1]!];
  for (const v of p.slice(2)) {
    const b: number[] = [v & 0x7f]; let x = Math.floor(v / 128);
    while (x > 0) { b.unshift((x & 0x7f) | 0x80); x = Math.floor(x / 128); }
    out.push(...b);
  }
  return tlv(0x06, Uint8Array.from(out));
}

export function oidString(body: Uint8Array): string {
  const out = [Math.floor(body[0]! / 40), body[0]! % 40];
  let v = 0;
  for (const b of body.subarray(1)) { v = v * 128 + (b & 0x7f); if (!(b & 0x80)) { out.push(v); v = 0; } }
  return out.join(".");
}

/** One parsed element: its tag, its body, and the whole encoding (header + body). */
export type Node = { tag: number; body: Uint8Array; raw: Uint8Array; children: Node[] };

export function parse(buf: Uint8Array, start = 0, end = buf.length): Node[] {
  const out: Node[] = [];
  let i = start;
  while (i < end) {
    const tag = buf[i]!; let n = buf[i + 1]!; let h = 2;
    if (n & 0x80) { const k = n & 0x7f; n = 0; for (let j = 0; j < k; j++) n = n * 256 + buf[i + 2 + j]!; h = 2 + k; }
    const body = buf.subarray(i + h, i + h + n);
    const constructed = (tag & 0x20) !== 0;
    out.push({ tag, body, raw: buf.subarray(i, i + h + n), children: constructed ? parse(buf, i + h, i + h + n) : [] });
    i += h + n;
  }
  return out;
}

export const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
export const pem = (label: string, der: Uint8Array) => `-----BEGIN ${label}-----\n${b64(der).match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;
export { concat };
