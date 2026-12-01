import { z } from "zod";

/**
 * docs/35 — what a scale device is set to (scale_devices.settings). Pure: the server, the editor and the tests share it.
 * The formats are generic on purpose: every scale brand's PC software imports a delimited or fixed-width file, and a
 * scale that takes items over the network takes text lines — the column list / line template is copied from the
 * scale's manual, so no brand is guessed at.
 */
export const COLUMN_KEYS = ["plu", "itemCode", "name", "price", "cents", "unit", "shelfDays", "tareG", "sku", "category"] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export const COLUMN_LABELS: Record<ColumnKey, string> = {
  plu: "Scale code (PLU)", itemCode: "Item code as in the barcode (zero-padded)", name: "Name", price: "Price per kg / piece (240.00)",
  cents: "Price in paise / cents (24000)", unit: "Weighed or counted", shelfDays: "Use-by days", tareG: "Tare (grams)", sku: "SKU", category: "Category",
};

export const fileFormatSchema = z.object({
  delimiter: z.enum([",", ";", "\t", "|", "fixed"]).default(","),
  header: z.boolean().default(true),
  quote: z.boolean().default(true),
  columns: z.array(z.object({ key: z.enum(COLUMN_KEYS), header: z.string().trim().max(40).default(""), width: z.coerce.number().int().min(0).max(80).default(0) })).min(1, "Pick at least one column").max(20),
  weighedCode: z.string().trim().max(10).default("kg"),
  countedCode: z.string().trim().max(10).default("pcs"),
  lineEnding: z.enum(["crlf", "lf"]).default("crlf"),
  extension: z.enum(["csv", "txt"]).default("csv"),
  fileName: z.string().trim().regex(/^[A-Za-z0-9 _.-]{1,60}$/, "Letters, digits, space, _ . - only").default("scale-items"),
});
export type ScaleFileFormat = z.infer<typeof fileFormatSchema>;

export const tcpSchema = z.object({
  /** sent once before the items ({count} = how many) */
  header: z.string().max(500).default(""),
  /** one per item — placeholders in lib/scales/template.ts */
  line: z.string().max(1000).default(""),
  /** sent once after the items */
  footer: z.string().max(500).default(""),
  /** for an item taken off the scale since the last send (blank = the scale keeps it) */
  deleteLine: z.string().max(500).default(""),
  lineEnding: z.enum(["crlf", "lf", "cr", "none"]).default("crlf"),
  /** latin1: one byte per letter (most scales); utf8 for scales that print other scripts */
  encoding: z.enum(["latin1", "utf8"]).default("latin1"),
  /** wait for the scale to answer each line before the next (scales that reply ACK) */
  waitReply: z.boolean().default(false),
  replyTimeoutMs: z.coerce.number().int().min(100).max(20000).default(2000),
  /** pause between lines, for slow scales */
  delayMs: z.coerce.number().int().min(0).max(2000).default(0),
});
export type ScaleTcpSettings = z.infer<typeof tcpSchema>;

export type ScaleDeviceSettings = { file?: Partial<ScaleFileFormat>; tcp?: Partial<ScaleTcpSettings> };

/** Ready-made file layouts (the editor fills the columns from these; staff then match them to the scale's import). */
export const FILE_PRESETS: Record<string, { label: string; format: ScaleFileFormat }> = {
  csv: { label: "CSV with headings (Excel, most scale software)", format: fileFormatSchema.parse({ columns: [{ key: "plu", header: "PLU" }, { key: "name", header: "Name" }, { key: "price", header: "Price" }, { key: "unit", header: "Unit" }, { key: "shelfDays", header: "Use by days" }, { key: "tareG", header: "Tare g" }, { key: "itemCode", header: "Item code" }] }) },
  semicolon: { label: "Semicolon-separated (European Excel)", format: fileFormatSchema.parse({ delimiter: ";", columns: [{ key: "plu", header: "PLU" }, { key: "name", header: "Name" }, { key: "price", header: "Price" }, { key: "unit", header: "Unit" }, { key: "shelfDays", header: "Use by days" }] }) },
  tab: { label: "Tab-separated text, no headings", format: fileFormatSchema.parse({ delimiter: "\t", header: false, quote: false, extension: "txt", columns: [{ key: "plu" }, { key: "name" }, { key: "cents" }, { key: "unit" }, { key: "shelfDays" }], weighedCode: "0", countedCode: "1" }) },
  fixed: { label: "Fixed-width text (columns padded)", format: fileFormatSchema.parse({ delimiter: "fixed", header: false, quote: false, extension: "txt", columns: [{ key: "plu", width: 6 }, { key: "name", width: 24 }, { key: "cents", width: 8 }, { key: "unit", width: 1 }, { key: "shelfDays", width: 3 }], weighedCode: "0", countedCode: "1" }) },
};
export const DEFAULT_FILE_FORMAT: ScaleFileFormat = FILE_PRESETS.csv!.format;
export const DEFAULT_TCP: ScaleTcpSettings = tcpSchema.parse({});

export function fileFormatOf(settings: ScaleDeviceSettings | null | undefined): ScaleFileFormat {
  const r = fileFormatSchema.safeParse({ ...DEFAULT_FILE_FORMAT, ...(settings?.file ?? {}) });
  return r.success ? r.data : DEFAULT_FILE_FORMAT;
}
export function tcpOf(settings: ScaleDeviceSettings | null | undefined): ScaleTcpSettings {
  const r = tcpSchema.safeParse({ ...DEFAULT_TCP, ...(settings?.tcp ?? {}) });
  return r.success ? r.data : DEFAULT_TCP;
}

export const CONNECTIONS = {
  file: { label: "Export file only", desc: "No connection. Download the file and import it in the scale's own software." },
  folder: { label: "Folder on the shop PC", desc: "The shop PC writes the file into a folder the scale's software picks up (import / auto-import folder)." },
  tcp: { label: "Network (direct)", desc: "The shop PC sends the items to the scale's IP address and port, as lines set up from the scale's manual." },
} as const;
export type ScaleConnection = keyof typeof CONNECTIONS;

/** Module settings kept in businesses.settings.scales (the barcode format stays in settings.scaleBarcode). */
export const scaleModuleSchema = z.object({
  /** the first code given when codes are filled in automatically */
  pluStart: z.coerce.number().int().min(1).max(9_999_999).default(1),
  /** send changed prices to the scales by themselves (else the scales page shows what is waiting) */
  autoSend: z.boolean().default(false),
});
export type ScaleModuleSettings = z.infer<typeof scaleModuleSchema>;
export function scaleModuleOf(settings: Record<string, unknown> | null | undefined): ScaleModuleSettings {
  const r = scaleModuleSchema.safeParse(settings?.scales ?? {});
  return r.success ? r.data : scaleModuleSchema.parse({});
}
