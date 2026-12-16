/**
 * Desktop licences (docs/19 §5): a small JSON document signed with Ed25519 by the website — `<payload b64url>.<sig b64url>`.
 * The website signs with LICENCE_PRIVATE_KEY (PKCS#8, base64, server secret); the desktop app and its local server
 * verify with LICENCE_PUBLIC_KEY (raw 32 bytes, base64) built into the app. WebCrypto: Workers, Node and Electron alike.
 * `pnpm licence:keygen` makes the pair.
 */
import type { CompanyDetails } from "@/lib/platform/company-details";

export type LicenceStatus = "active" | "suspended" | "expired" | "revoked";
export type LicencePayload = {
  v: 1;
  lid: number;                 // licence id (history row)
  bid: number;                 // business (control database id)
  business: string;
  did: number;                 // device id
  machine: string;             // sha256 of the PC's hardware id — must match the PC that reads it
  node: string | null;         // bill-series code of this PC (S1, S2 …)
  plan: string;
  setups: string[];
  workAs?: "hub";              // a setup D PC that becomes the shop PC: it downloads the business and syncs (docs/40 §5)
  cloud?: boolean;             // the business lives on the website (not offline-only): a PC never starts a business of its own
  features: { modules?: string[]; maxUsers?: number | null; maxLocations?: number | null };
  status: LicenceStatus;
  issuedAt: string;
  renewBy: string;             // renew (online) before this …
  graceUntil: string;          // … and it keeps working with a warning until this; then read-only
  updatesUntil: string | null; // one-time plans: new versions until this
  paidUntil?: string | null;    // the paid period ends (null = no end); for the PC's Sync result and Companies window
  company?: CompanyDetails | null; // offline companies: the registered details (docs/39 §12.6); the PC builds and keeps its business from them
};

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const ED = { name: "Ed25519" } as const;

export async function signLicence(payload: LicencePayload, privateKeyB64: string): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", unb64(privateKeyB64), ED, false, ["sign"]);
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign(ED, key, body));
  return `${b64u(body)}.${b64u(sig)}`;
}

/** The payload if the signature is ours, else null. Says nothing about dates — see licenceState. */
export async function verifyLicence(token: string | null | undefined, publicKeyB64: string | undefined): Promise<LicencePayload | null> {
  if (!token || !publicKeyB64) return null;
  const [body, sig] = token.trim().split(".");
  if (!body || !sig) return null;
  try {
    const key = await crypto.subtle.importKey("raw", unb64(publicKeyB64), ED, false, ["verify"]);
    const bytes = unb64u(body);
    if (!(await crypto.subtle.verify(ED, key, unb64u(sig), bytes))) return null;
    const p = JSON.parse(new TextDecoder().decode(bytes)) as LicencePayload;
    return p.v === 1 ? p : null;
  } catch { return null; }
}

/** valid → fine; grace → works, renew soon; read_only → nothing new may be entered. */
export function licenceState(p: LicencePayload, now = new Date()): { state: "valid" | "grace" | "read_only"; daysLeft: number } {
  const day = 86400_000;
  if (p.status !== "active") return { state: "read_only", daysLeft: 0 };
  const renewBy = new Date(p.renewBy).getTime(), grace = new Date(p.graceUntil).getTime();
  if (now.getTime() <= renewBy) return { state: "valid", daysLeft: Math.ceil((renewBy - now.getTime()) / day) };
  if (now.getTime() <= grace) return { state: "grace", daysLeft: Math.ceil((grace - now.getTime()) / day) };
  return { state: "read_only", daysLeft: 0 };
}
