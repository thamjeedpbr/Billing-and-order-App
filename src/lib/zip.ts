/**
 * A small store-only ZIP writer (no compression) that works on Workers: each file is added whole, so its CRC-32 and
 * size are known before its header is written, and only the central directory (a few dozen bytes a file) is kept.
 * Use `zipStream()` to stream a large archive to the browser, or `zipBytes()` for a small one (tests).
 * Not ZIP64: up to 65,535 files and 4 GB — the ZATCA archive is capped well below that (docs/36 L3).
 */

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS date/time of `d` as the clock reads it in UTC (ZIP has no time zone). */
function dosTime(d: Date) {
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  const date = ((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

export type ZipEntry = { name: string; data: Uint8Array | string; date?: Date };

const enc = new TextEncoder();

export class ZipWriter {
  private central: Uint8Array[] = [];
  private offset = 0;
  private count = 0;

  /** The local header + data of one file; keep the central-directory record for `finish()`. */
  add(e: ZipEntry): Uint8Array {
    const data = typeof e.data === "string" ? enc.encode(e.data) : e.data;
    const name = enc.encode(e.name);
    const crc = crc32(data);
    const { time, date } = dosTime(e.date ?? new Date());
    if (this.count >= 0xffff || this.offset + 30 + name.length + data.length > 0xffffffff) throw new Error("ZIP too large");
    const local = new Uint8Array(30 + name.length + data.length);
    const v = new DataView(local.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); // UTF-8 names
    v.setUint16(8, 0, true); v.setUint16(10, time, true); v.setUint16(12, date, true);
    v.setUint32(14, crc, true); v.setUint32(18, data.length, true); v.setUint32(22, data.length, true);
    v.setUint16(26, name.length, true); v.setUint16(28, 0, true);
    local.set(name, 30); local.set(data, 30 + name.length);

    const c = new Uint8Array(46 + name.length);
    const w = new DataView(c.buffer);
    w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true); w.setUint16(8, 0x0800, true);
    w.setUint16(10, 0, true); w.setUint16(12, time, true); w.setUint16(14, date, true);
    w.setUint32(16, crc, true); w.setUint32(20, data.length, true); w.setUint32(24, data.length, true);
    w.setUint16(28, name.length, true); w.setUint32(42, this.offset, true);
    c.set(name, 46);
    this.central.push(c);
    this.offset += local.length; this.count++;
    return local;
  }

  /** The central directory and end record. */
  finish(): Uint8Array {
    const size = this.central.reduce((a, c) => a + c.length, 0);
    const out = new Uint8Array(size + 22);
    let p = 0;
    for (const c of this.central) { out.set(c, p); p += c.length; }
    const v = new DataView(out.buffer);
    v.setUint32(p, 0x06054b50, true); v.setUint16(p + 8, this.count, true); v.setUint16(p + 10, this.count, true);
    v.setUint32(p + 12, size, true); v.setUint32(p + 16, this.offset, true);
    return out;
  }
}

/** Stream a ZIP: `files` yields entries one at a time (e.g. page by page from the database). */
export function zipStream(files: AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
  const z = new ZipWriter();
  const it = files[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const r = await it.next();
        if (r.done) { ctrl.enqueue(z.finish()); ctrl.close(); return; }
        ctrl.enqueue(z.add(r.value));
      } catch (e) { ctrl.error(e); }
    },
    async cancel() { await it.return?.(); },
  });
}

/** The whole ZIP in memory (small archives, tests). */
export function zipBytes(files: ZipEntry[]): Uint8Array {
  const z = new ZipWriter();
  const parts = [...files.map((f) => z.add(f)), z.finish()];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let p = 0; for (const x of parts) { out.set(x, p); p += x.length; }
  return out;
}
