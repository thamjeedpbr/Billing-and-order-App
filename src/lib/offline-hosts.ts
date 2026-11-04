import { z } from "zod";

/**
 * The shop PC (hub) a counter falls back to when the website can't be reached (docs/18 §7d). Saved per company in
 * `businesses.settings.offline_hosts`; the desktop app on each counter picks the list up while it is online and keeps
 * a copy, so it knows where to go when the internet drops.
 */
export type OfflineHost = { name: string; address: string; port: number };
export type OfflineHosts = { enabled: boolean; hosts: OfflineHost[] };

export const DEFAULT_HUB_PORT = 3017;
export const MAX_OFFLINE_HOSTS = 5;

// an IPv4 address on the shop network, or a name such as shop-pc.local
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
export const isHostAddress = (s: string) => IPV4.test(s) || (HOSTNAME.test(s) && !/^\d+(\.\d+)*$/.test(s));

export const offlineHostSchema = z.object({
  name: z.string().trim().max(40).default(""),
  address: z.string().trim().toLowerCase().refine(isHostAddress, "An IP address such as 192.168.1.20, or a PC name"),
  port: z.coerce.number().int().min(1, "1–65535").max(65535, "1–65535"),
});
export const offlineHostsSchema = z.object({
  enabled: z.boolean(),
  hosts: z.array(offlineHostSchema).max(MAX_OFFLINE_HOSTS, `At most ${MAX_OFFLINE_HOSTS} addresses`),
});

export function offlineHosts(settings: unknown): OfflineHosts {
  const raw = (settings as { offline_hosts?: unknown } | null | undefined)?.offline_hosts;
  const p = offlineHostsSchema.safeParse(raw);
  return p.success ? p.data : { enabled: false, hosts: [] };
}

export const hostOrigin = (h: Pick<OfflineHost, "address" | "port">) => `http://${h.address}:${h.port}`;
