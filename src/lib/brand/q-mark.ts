/**
 * The Quikpair ERP logo: the same open Q as quikpair.com (its logo.png, 512 × 512), in blues instead of sunrise-to-violet.
 * The ring is centred at (235, 226), radius 150 and 80 thick. It starts just right of 12 o'clock and runs anticlockwise
 * round to 2 o'clock, leaving the gap at the top right; the tail sits at the bottom right.
 * SVG has no conic gradient, so the ring is drawn as short slices, each one colour along the way. The React mark
 * (components/brand/Logo.tsx), the icon files (scripts/make-brand-icons.ts) and the Android vector all use this.
 */
export type QPalette = "blue" | "bright" | "white" | "ink";

const PALETTES: Record<QPalette, { stops: [number, string][]; tail: string }> = {
  // light sky at the top end → navy at the right end
  blue: { stops: [[0, "#8FE0FF"], [0.12, "#4FC0FF"], [0.28, "#2F8BFF"], [0.48, "#5B8EF5"], [0.68, "#1A5FE0"], [1, "#0B3D91"]], tail: "#1652D4" },
  // on the navy bar the deep end would vanish, so it stops at a brighter blue
  bright: { stops: [[0, "#C4EEFF"], [0.15, "#7FD0FF"], [0.35, "#4FA6FF"], [0.7, "#3F86FF"], [1, "#4A8CFF"]], tail: "#4A8CFF" },
  white: { stops: [[0, "#FFFFFF"], [1, "#FFFFFF"]], tail: "#FFFFFF" },
  ink: { stops: [[0, "#121C2E"], [1, "#121C2E"]], tail: "#121C2E" },
};

export const Q_BOX = 512;
const CX = 235, CY = 226, R = 150, W = 80, A0 = -84.3, SWEEP = 305;
export const Q_TAIL = { x1: 352, y1: 372, x2: 410, y2: 438, width: 76 };

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function mix(stops: [number, string][], t: number) {
  let i = 0;
  while (i < stops.length - 2 && t > stops[i + 1]![0]) i++;
  const [t0, c0] = stops[i]!, [t1, c1] = stops[i + 1]!;
  const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const a = hex(c0), b = hex(c1);
  return "#" + a.map((v, j) => Math.round(v + (b[j]! - v) * k).toString(16).padStart(2, "0")).join("").toUpperCase();
}
const pt = (deg: number): [number, number] => { const r = (deg * Math.PI) / 180; return [CX + R * Math.cos(r), CY + R * Math.sin(r)]; };
const f = (n: number) => Number(n.toFixed(1));

export type QParts = {
  tail: { x1: number; y1: number; x2: number; y2: number; width: number; color: string };
  /** arc slices, start to end; each overlaps the next a little so no hairline shows between them */
  slices: { x0: number; y0: number; x1: number; y1: number; color: string }[];
  caps: { cx: number; cy: number; color: string }[];
  radius: number; width: number;
};

/** One solid colour needs only one arc; a gradient is cut into `n` slices. */
export function qParts(palette: QPalette, n = 64): QParts {
  const p = PALETTES[palette];
  const solid = p.stops.every(([, c]) => c === p.stops[0]![1]);
  const N = solid ? 2 : n; // two halves: one SVG arc can't run more than 360° but can't be a full circle either
  const slices = Array.from({ length: N }, (_, i) => {
    const a = A0 - (SWEEP * i) / N, b = A0 - (SWEEP * (i + 1)) / N - (i < N - 1 && !solid ? 0.8 : 0);
    const [x0, y0] = pt(a), [x1, y1] = pt(b);
    return { x0: f(x0), y0: f(y0), x1: f(x1), y1: f(y1), color: mix(p.stops, (i + 0.5) / N) };
  });
  const [sx, sy] = pt(A0), [ex, ey] = pt(A0 - SWEEP);
  return {
    tail: { ...Q_TAIL, color: p.tail },
    slices,
    caps: [{ cx: f(sx), cy: f(sy), color: mix(p.stops, 0) }, { cx: f(ex), cy: f(ey), color: mix(p.stops, 1) }],
    radius: R, width: W,
  };
}

/** SVG path for one slice: a short anticlockwise arc. */
export const sliceD = (s: QParts["slices"][number]) => `M${s.x0} ${s.y0}A${R} ${R} 0 0 0 ${s.x1} ${s.y1}`;

/** The mark as SVG markup, for icon files. `tile`: a white rounded square behind the Q (app icons). */
export function qMarkSvg(palette: QPalette, opts: { tile?: "rounded" | "square"; size?: number } = {}) {
  const q = qParts(palette);
  const ring = [
    `<path d="M${q.tail.x1} ${q.tail.y1}L${q.tail.x2} ${q.tail.y2}" stroke="${q.tail.color}" stroke-width="${q.tail.width}" stroke-linecap="round"/>`,
    ...q.slices.map((s) => `<path d="${sliceD(s)}" fill="none" stroke="${s.color}" stroke-width="${q.width}"/>`),
    ...q.caps.map((c) => `<circle cx="${c.cx}" cy="${c.cy}" r="${q.width / 2}" fill="${c.color}"/>`),
  ].join("");
  const body = opts.tile
    ? `<rect width="512" height="512" rx="${opts.tile === "rounded" ? 116 : 0}" fill="#FFFFFF"/><g transform="translate(64 60) scale(.76)">${ring}</g>`
    : ring;
  const size = opts.size ? ` width="${opts.size}" height="${opts.size}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"${size}>${body}</svg>`;
}
