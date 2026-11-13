import { toPrinterBytes, type PrinterProfile } from "./escpos";
import { labelPayloadBytes } from "./label";

/**
 * The bytes of a queued print job. A label job (`kind = 'label'`) already holds the label printer's own commands
 * (TSPL / ZPL, lib/print/label.ts): they go out as they are, with no ESC/POS conversion. Everything else is a plain-text
 * ticket turned into ESC/POS / Star bytes.
 */
export function jobBytes(job: { kind: string; payload: string; printer: PrinterProfile }): Uint8Array {
  return job.kind === "label" ? labelPayloadBytes(job.payload) : toPrinterBytes(job.payload, job.printer);
}
