/**
 * "Printer for this counter": where a bill's receipt goes on this device. Pure — the POS (components/pos) does the
 * printing. The desktop app keeps its own choice (window.desktop.printers), unless a Bluetooth printer is chosen there; a browser or tablet keeps the network or
 * Bluetooth printer's id in the `pos_printer` cookie, with the company it belongs to (ids repeat between companies).
 */
export type CounterPrinter = { id: number; name: string; paperWidthMm: number; /** printed by the tablet or PC it is paired with, not by the shop PC */ bluetooth?: boolean };

export const printerCookie = (businessId: number, printerId: number | null) => (printerId ? `${businessId}-${printerId}` : "");
/** The printer chosen on this device, if it is this company's and still set up. `gone`: chosen here, but no longer there. */
export function chosenPrinter(cookie: string | undefined, businessId: number, printers: CounterPrinter[]): { printer: CounterPrinter | null; gone: boolean } {
  const m = /^(\d+)-(\d+)$/.exec(cookie ?? "");
  if (!m || Number(m[1]) !== businessId) return { printer: null, gone: false };
  const printer = printers.find((p) => p.id === Number(m[2])) ?? null;
  return { printer, gone: !printer };
}

/**
 * - `desktop`: the app's own window, straight to the installed printer chosen in the app;
 * - `network`: a picture to the network or Bluetooth printer chosen on this device, through the print queue;
 * - `dialog`: the browser's print dialog;
 * - `none`: the Android app with no printer chosen (its one screen would leave the counter).
 */
export type ReceiptRoute = "desktop" | "network" | "dialog" | "none";
export function receiptRoute(v: { desktopApp: boolean; androidApp: boolean; printer: CounterPrinter | null }): ReceiptRoute {
  // a network printer's cookie is ignored in the desktop app, as before: its panel never sets one
  if (v.desktopApp && !v.printer?.bluetooth) return "desktop";
  if (v.printer) return "network";
  return v.androidApp ? "none" : "dialog";
}

/**
 * The same choice for a saved bill's receipt opened in its own window (Print in Sales, "Print again"): the printer this
 * page is sent to as a picture, or null = print the page itself. A frame is the counter's own: it already chose.
 */
export const pagePrinter = (v: { desktopApp: boolean; androidApp: boolean; framed: boolean; printer: CounterPrinter | null }): CounterPrinter | null =>
  (!v.framed && receiptRoute(v) === "network" ? v.printer : null);

export type JobState = { status: string; error: string | null };
/** `maybe`: the shop PC had it when we stopped waiting, so it may still come out of the printer. */
export type JobResult = { ok: true } | { ok: false; reason: string; maybe: boolean };

const QUEUE_WAIT = 20_000, SENT_WAIT = 45_000, STEP = 1_000;
export const NOT_COLLECTED = "No computer at the shop picked it up. Check that the Quikpair app is open on the shop PC.";
export const NOT_ANSWERING = "The printer is not answering. Check that it is switched on and connected.";
export const NOT_COLLECTED_BT = "No device picked it up. Open the Quikpair app on the tablet or PC this Bluetooth printer is paired with.";
/** What the counter reads: send.ts names the address and port, which help in Settings › Printers but not here. */
const plain = (error: string) => (/^Printer \S+:\d+ /.test(error) ? NOT_ANSWERING : error);
/**
 * Follow a receipt until it has printed. When it fails, or nobody collects it, it is taken back first — so trying
 * again, or printing another way, never gives two copies. A lost connection while asking counts as waiting.
 */
export async function followJob(io: { status: () => Promise<JobState | null>; cancel: () => Promise<JobState | null>; wait: (ms: number) => Promise<void> }, notCollected = NOT_COLLECTED): Promise<JobResult> {
  let reason: string | null = null;
  for (let waited = 0; waited < SENT_WAIT; waited += STEP) {
    await io.wait(STEP);
    const s = await io.status().catch(() => null);
    if (!s) continue;
    if (s.status === "printed") return { ok: true };
    if (s.status === "cancelled") return { ok: false, reason: reason ?? "The receipt was cancelled.", maybe: false };
    if (s.error) reason = plain(s.error);
    if (s.status === "failed" || (s.status === "queued" && waited >= QUEUE_WAIT)) {
      const c = await io.cancel().catch(() => null);
      if (c?.status === "cancelled") return { ok: false, reason: reason ?? notCollected, maybe: false };
      if (c?.status === "printed") return { ok: true };
    }
  }
  const last = await io.cancel().catch(() => null);
  if (last?.status === "printed") return { ok: true };
  return { ok: false, reason: reason ?? notCollected, maybe: last?.status !== "cancelled" };
}
