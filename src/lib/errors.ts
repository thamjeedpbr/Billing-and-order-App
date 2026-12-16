/** Throw from a service to show a message (optionally against one field) instead of the generic "Something went wrong". */
export class AppError extends Error {
  code?: string;
  constructor(message: string, public field?: string, code?: string) { super(message); this.code = code; }
}

/**
 * The node that owns a bill when the database refused a change to it (drizzle/custom/0004_sync.sql, sync_guard_owner):
 * "S1" for "SYNC_OWNER:S1" anywhere in the error or its causes; null for any other error.
 */
export function syncOwnerOf(e: unknown): string | null {
  for (let x = e, n = 0; x && n < 5; x = (x as { cause?: unknown }).cause, n++) {
    const m = /SYNC_OWNER:([A-Z][A-Z0-9]{0,7})/.exec(x instanceof Error ? x.message : String(x));
    if (m) return m[1]!;
  }
  return null;
}
/** The database refused a change because the business is moving, or has moved, to its shop PC (docs/40, sync_capture). */
export function businessClosed(e: unknown): boolean {
  for (let x = e, n = 0; x && n < 5; x = (x as { cause?: unknown }).cause, n++) if ((x instanceof Error ? x.message : String(x)).includes("BUSINESS_CLOSED")) return true;
  return false;
}
export const CLOSED_MESSAGE = "This business works on its shop PC now. Nothing was saved here.";
export const syncOwnerMessage = (node: string) =>
  node === "W" ? "This bill was made on the website — change it there." : `This bill was made on PC ${node} — change it on that PC (bills belong to the counter that made them).`;
