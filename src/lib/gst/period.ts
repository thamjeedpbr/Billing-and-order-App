/**
 * Return periods for the GST returns: a month ("m:2026-10") or a GST quarter ("q:2026-10" = Oct–Dec 2026, for QRMP
 * filers). GST quarters always start in April, July, October and January, whatever the business's own financial year.
 */
export type Period = { value: string; from: string; to: string; /** MMYYYY of the period's last month, as the portal names it */ fp: string; label: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Month `m` (1–12) of year `y` moved by `k` months. */
const shift = (y: number, m: number, k: number) => { const t = y * 12 + (m - 1) + k; return [Math.floor(t / 12), (t % 12) + 1] as const; };

export function parsePeriod(v: string | undefined): Period | null {
  const x = /^([mq]):(\d{4})-(\d{2})$/.exec(v ?? "");
  if (!x) return null;
  const y = Number(x[2]), m = Number(x[3]);
  if (m < 1 || m > 12) return null;
  if (x[1] === "m") return { value: v!, from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}`, fp: `${pad(m)}${y}`, label: `${MONTHS[m - 1]} ${y}` };
  if ((m - 1) % 3 !== 0) return null;
  const [ey, em] = shift(y, m, 2);
  return { value: v!, from: `${y}-${pad(m)}-01`, to: `${ey}-${pad(em)}-${pad(lastDay(ey, em))}`, fp: `${pad(em)}${ey}`, label: `${MONTHS[m - 1]}–${MONTHS[em - 1]} ${ey} (quarter)` };
}

/** The last 18 months and 6 GST quarters up to `today` (YYYY-MM-DD), newest first; the default is last month. */
export function periodOptions(today: string): { options: Array<{ value: string; label: string }>; default: string } {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const months = Array.from({ length: 18 }, (_, i) => { const [yy, mm] = shift(y, m, -i); return parsePeriod(`m:${yy}-${pad(mm)}`)!; });
  const qStart = m - ((m - 1) % 3);
  const quarters = Array.from({ length: 6 }, (_, i) => { const [yy, mm] = shift(y, qStart, -3 * i); return parsePeriod(`q:${yy}-${pad(mm)}`)!; });
  const [py, pm] = shift(y, m, -1);
  return { options: [...months, ...quarters].map((p) => ({ value: p.value, label: p.label })), default: `m:${py}-${pad(pm)}` };
}
