import "server-only";
import { deflateSync } from "node:zlib";
import { readableOn } from "./rules";

/** A square PNG with a bowl on `bg` — written by hand, so it needs no picture library on the server. */
export function drawnIcon(size: number, bg: string): Buffer {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const back = rgb(bg), ink = rgb(readableOn(bg));
  // in a 100 × 100 square: the bowl's rim, its body (half a disc), its foot
  const inside = (x: number, y: number) => (y >= 45 && y < 51 && x >= 20 && x <= 80) || (y >= 51 && (x - 50) ** 2 + (y - 48) ** 2 <= 27 ** 2 && y < 74) || (y >= 74 && y < 79 && x >= 38 && x <= 62)
    || [38, 50, 62].some((cx) => y >= 24 && y <= 39 && Math.abs(x - cx - 2 * Math.sin(((y - 24) / 15) * Math.PI * 2)) <= 1.8);
  const raw = Buffer.alloc((size * 3 + 1) * size), n = 3;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let hit = 0;
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (inside(((x + (a + 0.5) / n) / size) * 100, ((y + (b + 0.5) / n) / size) * 100)) hit++;
    const f = hit / (n * n), at = y * (size * 3 + 1) + 1 + x * 3;
    for (let c = 0; c < 3; c++) raw[at + c] = Math.round(back[c]! + (ink[c]! - back[c]!) * f);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function crc(b: Buffer): number {
  let c = 0xffffffff;
  for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
}
