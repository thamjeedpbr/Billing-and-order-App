/**
 * EAN-13, EAN-8 and UPC-A (GS1 retail barcodes): check digits, validation and the bars. Pure — server and browser.
 * A UPC-A is an EAN-13 with a leading 0, so it shares the EAN-13 bars.
 */
const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const R = L.map((p) => [...p].map((b) => (b === "1" ? "0" : "1")).join(""));
const G = R.map((p) => [...p].reverse().join(""));
/** which of L / G each of the six left digits uses, by the first digit */
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** The GS1 check digit for a body of digits (12 for EAN-13, 7 for EAN-8, 11 for UPC-A). */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

const LEN = { EAN13: 13, EAN8: 8, UPCA: 12 } as const;
export type GtinType = keyof typeof LEN;

/** True when the value is all digits, the right length, and its last digit is the right check digit. */
export function isValidGtin(type: GtinType, value: string): boolean {
  return new RegExp(`^\\d{${LEN[type]}}$`).test(value) && gtinCheckDigit(value.slice(0, -1)) === Number(value.slice(-1));
}

/**
 * The full code to print: a value one digit short gets its check digit; a full-length value must already be valid.
 * Null when it can't be this kind of barcode (letters, wrong length, wrong check digit).
 */
export function completeGtin(type: GtinType, value: string): string | null {
  const v = value.trim();
  if (!/^\d+$/.test(v)) return null;
  if (v.length === LEN[type] - 1) return v + gtinCheckDigit(v);
  return isValidGtin(type, v) ? v : null;
}

/** Module widths, bar first, alternating bar / space, from a string of 1 (bar) and 0 (space) modules. */
function runs(bits: string): number[] {
  const out: number[] = [];
  let n = 0, cur = "1";
  for (const b of bits) { if (b === cur) n++; else { out.push(n); n = 1; cur = b; } }
  out.push(n);
  return out;
}

/** Bars of a valid, complete code (see `completeGtin`). */
export function gtinModules(type: GtinType, value: string): number[] {
  if (type === "EAN8") {
    const d = [...value].map(Number);
    return runs(`101${d.slice(0, 4).map((n) => L[n]).join("")}01010${d.slice(4).map((n) => R[n]).join("")}101`);
  }
  const v = type === "UPCA" ? `0${value}` : value;
  const d = [...v].map(Number);
  const parity = PARITY[d[0]!]!;
  const left = d.slice(1, 7).map((n, i) => (parity[i] === "L" ? L[n] : G[n])).join("");
  return runs(`101${left}01010${d.slice(7).map((n) => R[n]).join("")}101`);
}

/**
 * An in-store EAN-13 (GS1 "restricted circulation", prefix 2): `20` + 2 digits for the PC that made it (00 = the
 * website) + an 8-digit running number + the check digit. The PC digits keep two machines that are apart from handing
 * out the same code. `20` is kept for these; weighing-scale labels use 21–29 (lib/barcode/scan.ts).
 */
export function instoreEan13(seq: number, node = 0): string {
  if (!Number.isInteger(seq) || seq < 1 || seq > 99_999_999) throw new Error("In-store barcode numbers are used up");
  const body = `20${String(Math.abs(Math.floor(node)) % 100).padStart(2, "0")}${String(seq).padStart(8, "0")}`;
  return body + gtinCheckDigit(body);
}
