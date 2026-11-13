/**
 * Code 128 barcodes drawn as SVG, no library (product labels, `app/(print)/labels`). Pure: runs on the server and in
 * the browser. Code set C (digit pairs) for an all-digit value of even length ≥ 4, else code set B (printable ASCII).
 * Characters outside ASCII 32–126 are dropped.
 */

/** Bar/space widths (in modules) of the 107 Code 128 symbols; 106 = stop (with its final 2-module bar). */
const PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];
const START_B = 104, START_C = 105, STOP = 106, CODE_B = 100;

/** The symbol values (start … checksum, stop) for a value. */
export function code128Codes(value: string): number[] {
  const text = [...value].filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 && c <= 126; }).join("");
  // all digits: code set C (two digits a symbol); an odd count ends with CODE B (100) and the last digit, so a 15-digit
  // IMEI stays as short as a 14-digit code instead of falling back to set B (twice as long, bars too thin on a label)
  const useC = /^\d+$/.test(text) && text.length >= 4;
  const codes: number[] = [useC ? START_C : START_B];
  if (useC) {
    const even = text.length - (text.length % 2);
    for (let i = 0; i < even; i += 2) codes.push(Number(text.slice(i, i + 2)));
    if (even < text.length) codes.push(CODE_B, text.charCodeAt(even) - 32);
  } else for (const ch of text) codes.push(ch.charCodeAt(0) - 32);
  const check = codes.reduce((sum, c, i) => sum + c * (i === 0 ? 1 : i), 0) % 103;
  return [...codes, check, STOP];
}

/** Module widths, bar first, alternating bar / space (quiet zones not included). */
export function code128Modules(value: string): number[] {
  return code128Codes(value).flatMap((c) => [...PATTERNS[c]!].map(Number));
}

/**
 * An SVG of the barcode, `width` × `height` in the caller's units (mm on labels) with a quiet zone of 10 modules each
 * side. Bars are rects so it prints crisply at any size.
 */
export function code128Svg(value: string, opts: { width: number; height: number; unit?: string } = { width: 40, height: 12 }): string {
  const mods = code128Modules(value);
  const total = mods.reduce((a, m) => a + m, 0) + 20;
  let x = 10; const rects: string[] = [];
  mods.forEach((w, i) => { if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${w}" height="1"/>`); x += w; });
  const u = opts.unit ?? "mm";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${opts.width}${u}" height="${opts.height}${u}" viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges" fill="#000">${rects.join("")}</svg>`;
}
