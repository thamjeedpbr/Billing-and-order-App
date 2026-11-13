import type { AttachmentView } from "@/lib/services/attachments";

/**
 * On-screen customer signatures (docs/25): an attachment of kind `signature` named `signature-<moment>.png`
 * (services/attachments.ts checks the name). Pure — used by the record pages, the prints and the signature pad.
 */
export type SignatureMoment = "intake" | "delivery" | "handover";
export const SIGNATURE_LABEL: Record<SignatureMoment, string> = { intake: "At intake", delivery: "At delivery", handover: "At hand over" };

/** The latest signature per moment (the list comes oldest first, so the last one wins). */
export function latestSignatures(all: AttachmentView[]) {
  const out: Partial<Record<SignatureMoment, AttachmentView>> = {};
  for (const a of all) {
    if (a.kind !== "signature") continue;
    const m = a.fileName.replace(/^signature-|\.png$/g, "") as SignatureMoment;
    if (m in SIGNATURE_LABEL) out[m] = a;
  }
  return out;
}
