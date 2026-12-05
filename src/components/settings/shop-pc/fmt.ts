/** Small formatters for Settings › Shop PC (docs/18 §7h). */
const GB = 1024 ** 3, MB = 1024 ** 2;
export const fmtBytes = (b: number | null | undefined) => (b == null ? "—" : b >= GB ? `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB` : `${Math.round(b / MB)} MB`);
export function fmtSpan(s: number): string {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} day${d > 1 ? "s" : ""} ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
/** "just now", "4 min ago", "3 h ago", "2 days ago" */
export function ago(at: string | number | null | undefined, now: number): string {
  if (at == null) return "never";
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  return s < 45 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} day${s >= 172800 ? "s" : ""} ago`;
}
