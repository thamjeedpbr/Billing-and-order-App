import { z } from "zod";

/**
 * docs/36 §9 — a PC's ZATCA records go up to the website (/api/sync/zatca), and the website's answers for that PC's
 * bills come back down. Rows are named by uids (a document's `uid`, a shop's `uid`) or by the PC's own ids (units,
 * attempts, versions); the website keeps them with `node` = that PC. The private key never leaves the PC.
 */
const ts = z.string().datetime({ offset: true });
const msgs = z.array(z.string().max(2000)).max(50).nullable();

export const unitUp = z.object({
  id: z.number().int().positive(),
  locationUid: z.string().uuid().nullable(),
  env: z.enum(["sandbox", "simulation", "production"]),
  commonName: z.string().max(200), serialNumber: z.string().max(300), orgUnit: z.string().max(200), invoiceTypes: z.string().regex(/^[01]{4}$/),
  status: z.string().max(20), icv: z.number().int().min(0), lastHash: z.string().max(200).nullable(), lastError: z.string().max(1000).nullable(),
  certificate: z.string().max(20000).nullable(), certExpiresAt: ts.nullable(),
  /** the production login (token + secret) — lets the website send this PC's signed bills; it can't sign */
  productionToken: z.string().max(20000).nullable(), productionSecret: z.string().max(2000).nullable(),
  createdAt: ts,
});
export const docUp = z.object({
  u: z.string().uuid(), unitId: z.number().int().positive(),
  kind: z.enum(["standard", "simplified"]), docType: z.string().max(20), uuid: z.string().uuid(), icv: z.number().int().positive(),
  pih: z.string().max(200), hash: z.string().max(200), qr: z.string().max(20000), xml: z.string().max(2_000_000),
  status: z.string().max(20), attempts: z.number().int().min(0), http: z.number().int().nullable(), warnings: msgs, errors: msgs,
  clearedXml: z.string().max(2_000_000).nullable(), submittedAt: ts.nullable(), signedAt: ts,
  /** when the PC means to send it (its send times); null = straight away */
  sendAfter: ts.nullable(),
});
export const versionUp = z.object({
  u: z.string().uuid(), unitId: z.number().int().positive(),
  kind: z.string().max(20), docType: z.string().max(20), uuid: z.string().uuid(), icv: z.number().int().positive(),
  pih: z.string().max(200), hash: z.string().max(200), xml: z.string().max(2_000_000), status: z.string().max(20), http: z.number().int().nullable(),
  warnings: msgs, errors: msgs, signedAt: ts, replacedAt: ts,
});
export const attemptUp = z.object({
  id: z.number().int().positive(), u: z.string().uuid(), uuid: z.string().uuid(), mode: z.string().max(40), http: z.number().int(),
  status: z.string().max(20), ms: z.number().int().nullable(), warnings: msgs, errors: msgs, at: ts,
});
export const zatcaUpBody = z.object({
  units: z.array(unitUp).max(50).optional(),
  docs: z.array(docUp).max(50).default([]),
  versions: z.array(versionUp).max(50).default([]),
  attempts: z.array(attemptUp).max(500).default([]),
  /** answers from the website this PC has applied: document uid + the answer's time */
  ack: z.array(z.object({ u: z.string().uuid(), at: ts })).max(200).default([]),
});
export type UnitUp = z.infer<typeof unitUp>;
export type DocUp = z.infer<typeof docUp>;
export type VersionUp = z.infer<typeof versionUp>;
export type AttemptUp = z.infer<typeof attemptUp>;
export type ZatcaUpBody = z.input<typeof zatcaUpBody>;

/** What the website did with one of this PC's bills: ZATCA's answer, and the sends it made. */
export type ResultDown = {
  u: string; uuid: string; status: string; http: number | null; attempts: number; warnings: string[] | null; errors: string[] | null;
  clearedXml: string | null; qr: string; submittedAt: string | null; at: string;
  sends: Array<{ mode: string; http: number; status: string; ms: number | null; warnings: string[] | null; errors: string[] | null; at: string }>;
};
export type ZatcaUpAnswer = { stored: { docs: number; versions: number; attempts: number }; results: ResultDown[] };

export const ACCEPTED_STATUSES = ["reported", "cleared", "warning"];
