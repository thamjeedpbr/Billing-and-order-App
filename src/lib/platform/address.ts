/**
 * A company's own web addresses (docs/45): `<subdomain>.<APP_BASE_DOMAIN>` and its own domain. Pure rules, shared by
 * the form, the service and the host lookup (lib/db/tenant.ts).
 */
export const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;
/** Names of ours on the base domain: never a company's. Add a name here when another app gets an address on it. */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set(["www", "erp", "app", "admin", "api", "mail", "downloads", "static",
  // in use on quikpair.com (its Cloudflare DNS list, 2027-01-02)
  "shop", "clinic", "clinic-dev", "backend", "ahlan", "al-hikmah", "ecom", "grob", "hikma", "kdeals", "kpb", "learn", "meet", "quiz", "service", "supply", "test", "test22"]);

/** What is wrong with a subdomain, or null. */
export function subdomainProblem(name: string): string | null {
  if (!SUBDOMAIN_RE.test(name)) return "3–30 letters, numbers or -, not starting or ending with -";
  return RESERVED_SUBDOMAINS.has(name) ? "That name is used by Quikpair — pick another" : null;
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
export const DOMAIN_RE = new RegExp(`^(?=.{4,253}$)(?:${LABEL}\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$`);

/** A typed domain (a pasted address is fine) as a bare host name, or what is wrong with it. `taken`: our own hosts. */
export function cleanDomain(typed: string, own: { baseDomain?: string | null; appUrl?: string | null } = {}): { host: string } | { problem: string } {
  const bad = { problem: "Type only the domain, like erp.theirshop.com" };
  let host: string;
  try {
    const t = typed.trim();
    const u = new URL(/^https?:\/\//i.test(t) ? t : `http://${t}`);
    if (u.username || u.password || u.port || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return bad;
    host = u.hostname.toLowerCase().replace(/\.$/, ""); // other alphabets come out as xn--…
  } catch { return bad; }
  if (!DOMAIN_RE.test(host)) return bad;
  const base = own.baseDomain?.toLowerCase();
  if (base && (host === base || host.endsWith(`.${base}`))) return { problem: `Use the subdomain box for a .${base} address` };
  if (own.appUrl && host === hostOf(own.appUrl)) return { problem: "That is this website's own address" };
  return { host };
}

export function hostOf(url: string): string | null {
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

/** Could this request's host be a company's own domain? Not the shared address, this machine or a bare IP. */
export function maybeOwnDomain(host: string | null | undefined, own: { baseDomain?: string | null; appUrl?: string | null }): string | null {
  const h = host?.toLowerCase().split(":")[0]?.replace(/\.$/, "");
  if (!h || !DOMAIN_RE.test(h) || h.endsWith(".localhost")) return null;
  const base = own.baseDomain?.toLowerCase();
  if (base && (h === base || h.endsWith(`.${base}`))) return null;
  return own.appUrl && h === hostOf(own.appUrl) ? null : h;
}
