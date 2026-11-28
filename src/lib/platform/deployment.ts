/**
 * Deployment licence (docs/19 §12): how many companies this installation of the website may hold. A copy of the app
 * handed to one customer on their own server/domain must not be resold as a SaaS, so the limit is SIGNED with our
 * licence private key (`pnpm deployment:licence`) and checked against our public key, built into the code below — an
 * edited or missing `DEPLOYMENT_LICENCE` can't raise it. Without a valid licence an installation holds ONE company.
 * erp.quikpair.com carries a licence with no limit; `pnpm dev` on localhost has none either (companyLimit below).
 */
export type DeploymentLicence = {
  v: 1;
  kind: "deployment";
  issuedTo: string;            // who it was issued to (shown in Super admin)
  maxBusinesses: number | null; // null = no limit
  domain: string | null;       // the site's domain (also its subdomains); null = any
  issuedAt: string;
};
export type CompanyLimit = { max: number | null; issuedTo: string | null; source: "licence" | "default" | "dev" };

/** Our licence public key — the same key as desktop/app.json (tests/deployment-licence.test.ts checks they match). */
export const PLATFORM_PUBLIC_KEY = "ko7jpjBHAz1nxdAC5M4w2/Tcqru1L6qVtvoG0ChnaeA=";
/** Companies an installation may hold without a valid deployment licence. */
export const DEFAULT_MAX_BUSINESSES = 1;

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const unb64u = (s: string) => unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function signDeploymentLicence(p: Omit<DeploymentLicence, "v" | "kind" | "issuedAt">, privateKeyB64: string): Promise<string> {
  const payload: DeploymentLicence = { v: 1, kind: "deployment", issuedAt: new Date().toISOString(), ...p };
  const key = await crypto.subtle.importKey("pkcs8", unb64(privateKeyB64), { name: "Ed25519" }, false, ["sign"]);
  const body = new TextEncoder().encode(JSON.stringify(payload));
  return `${b64u(body)}.${b64u(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, body)))}`;
}

export async function verifyDeploymentLicence(token: string | null | undefined, publicKeyB64 = PLATFORM_PUBLIC_KEY): Promise<DeploymentLicence | null> {
  const [body, sig] = (token ?? "").trim().split(".");
  if (!body || !sig) return null;
  try {
    const key = await crypto.subtle.importKey("raw", unb64(publicKeyB64), { name: "Ed25519" }, false, ["verify"]);
    const bytes = unb64u(body);
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, key, unb64u(sig), bytes))) return null;
    const p = JSON.parse(new TextDecoder().decode(bytes)) as DeploymentLicence;
    return p.v === 1 && p.kind === "deployment" ? p : null;
  } catch { return null; }
}

/** Does `host` (the request's host, port dropped) fall under the licence's domain? */
export function hostMatches(domain: string | null, host: string | null | undefined): boolean {
  if (!domain) return true;
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "");
  const d = domain.toLowerCase().replace(/^\*\./, "");
  return h === d || h.endsWith(`.${d}`);
}

/** This computer (localhost, 127.0.0.1, ::1), port dropped. */
export function isLocalHost(host: string | null | undefined): boolean {
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
}

/**
 * The company limit of this installation, for a request to `host`. `pnpm dev` on this computer has no limit (our own
 * development, against whatever database .env.local names). A production build on localhost still needs its licence,
 * so a copy installed for a customer can't lift its limit by being opened as localhost.
 */
export async function companyLimit(host: string | null | undefined, token = process.env.DEPLOYMENT_LICENCE, dev = process.env.NODE_ENV === "development"): Promise<CompanyLimit> {
  if (dev && isLocalHost(host)) return { max: null, issuedTo: "local development", source: "dev" };
  const p = await verifyDeploymentLicence(token);
  if (!p || !hostMatches(p.domain, host)) return { max: DEFAULT_MAX_BUSINESSES, issuedTo: null, source: "default" };
  return { max: p.maxBusinesses, issuedTo: p.issuedTo, source: "licence" };
}
