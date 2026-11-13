/**
 * Code 39 (digits, capital letters and - . space $ / + %), no check digit. Pure. Each character is 5 bars and 4 spaces,
 * three of the nine wide; a narrow space separates characters; `*` starts and ends the code.
 */
const TABLE: Record<string, string> = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw",
  "8": "wnnwnnwnn", "9": "nnwwnnwnn", A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn",
  G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn", K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww",
  O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn", S: "nnwnnnwwn", T: "nnnnwnwwn", U: "wwnnnnnnw", V: "nwwnnnnnw",
  W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn", "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn",
  $: "nwnwnwnnn", "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn",
};
export const CODE39_WIDE = 3;
export const CODE39_CHARS = Object.keys(TABLE).filter((c) => c !== "*");

/** The value as Code 39 can carry it (capitals), or null when it has a character Code 39 doesn't have. */
export function code39Value(value: string): string | null {
  const v = value.trim().toUpperCase();
  return v && [...v].every((c) => c !== "*" && TABLE[c]) ? v : null;
}

/** The narrow / wide pattern of every character with its start and stop `*` — one string of n and w per character. */
export function code39Patterns(value: string): string[] {
  return [..."*" + value + "*"].map((c) => TABLE[c]!);
}

/** Module widths, bar first, alternating bar / space (a 1-module gap between characters). */
export function code39Modules(value: string): number[] {
  const out: number[] = [];
  code39Patterns(value).forEach((p, i) => {
    if (i) out.push(1); // the gap: a space, falls on an odd index because each character has 9 elements
    for (const e of p) out.push(e === "w" ? CODE39_WIDE : 1);
  });
  return out;
}
