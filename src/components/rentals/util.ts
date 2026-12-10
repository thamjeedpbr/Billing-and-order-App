/** Small browser-side helpers for the rental screens (no money arithmetic here — the server prices). */

/** A Date / ISO string → the value a datetime-local input wants, on the browser's clock. */
export function toLocalInput(v: Date | string | null | undefined): string {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 16);
}
/** A datetime-local value → ISO (UTC) for the server; "" when empty / invalid. */
export function fromLocalInput(v: string): string {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

export const STATUS_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { draft: "neutral", confirmed: "blue", out: "amber", returned: "amber", closed: "green", cancelled: "red" };
export const STATUS_LABEL: Record<string, string> = { draft: "Quote", confirmed: "Booked", out: "Out", returned: "Back — to settle", closed: "Closed", cancelled: "Cancelled" };

/** Start / end for a date preset, from now. */
export function preset(kind: "today" | "1d" | "3d" | "1w" | "1m"): { start: string; end: string } {
  const now = new Date();
  if (kind === "today") {
    const a = new Date(now); a.setHours(8, 0, 0, 0);
    const b = new Date(now); b.setHours(20, 0, 0, 0);
    if (b <= now) b.setDate(b.getDate() + 1); // after 8 pm the same evening is already over
    return { start: toLocalInput(a < now && now.getHours() >= 8 ? now : a), end: toLocalInput(b) };
  }
  const hours = { "1d": 24, "3d": 72, "1w": 168, "1m": 720 }[kind];
  const a = new Date(now); a.setSeconds(0, 0);
  return { start: toLocalInput(a), end: toLocalInput(new Date(a.getTime() + hours * 3600000)) };
}
