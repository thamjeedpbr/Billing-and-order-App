/**
 * "Show print preview" for every print page except the POS receipt (that one has its own switch, device-prefs `preview`):
 * on, a print page shows the document and prints on a tap on Print; off, it prints by itself once it has loaded.
 * The business sets the default (Settings › Business › Printing, `settings.print.preview`); a device's own choice,
 * made on the print page, wins and is kept in a cookie. Pure, safe on server and client.
 */
export const PRINT_PREVIEW_COOKIE = "print_preview";

export const businessPrintPreview = (settings: unknown): boolean =>
  ((settings as { print?: { preview?: unknown } } | null | undefined)?.print?.preview ?? false) === true;

/** The device's cookie ("1" / "0") wins; else the business default. */
export const resolvePrintPreview = (cookie: string | undefined, businessDefault: boolean): boolean =>
  cookie === "1" ? true : cookie === "0" ? false : businessDefault;

/** Client: remember this device's choice (a year). */
export function setPrintPreviewPref(on: boolean) {
  try { document.cookie = `${PRINT_PREVIEW_COOKIE}=${on ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`; } catch {}
}
