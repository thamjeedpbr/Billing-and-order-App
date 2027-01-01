/**
 * A background refresh from the browser (app/api/poll): a plain GET, so it never waits in line with — or holds up — the
 * page's server actions (a Bill, a Send). Throws on a failed answer, like a failed action call.
 */
export async function poll<T>(what: "orders" | "kitchen-print" | "whatsapp" | "new-orders", params: Record<string, string | number> = {}): Promise<T> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const r = await fetch(`/api/poll/${what}${qs ? `?${qs}` : ""}`, { cache: "no-store", credentials: "same-origin" });
  if (!r.ok) throw new Error(`poll ${what}: ${r.status}`);
  return (await r.json()) as T;
}
