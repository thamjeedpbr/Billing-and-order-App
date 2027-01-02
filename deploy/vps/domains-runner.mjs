#!/usr/bin/env node
// /usr/local/lib/billing/domains-runner.mjs — companies' own web addresses (docs/45). Run as root by billing-domains.timer:
//   1. asks the app which addresses it should serve (GET /api/cron/addresses on this machine);
//   2. with a Cloudflare token, makes sure *.<APP_BASE_DOMAIN> points here (adds the record; never changes one);
//   3. checks each address points at this server, then gets its certificate (certbot, HTTP check);
//   4. writes one nginx file of its own, `billing-domains`, tests it, reloads — and puts the old file back if nginx refuses it;
//   5. tells the app which addresses work, or why not (Super admin › business › Web address).
// It never touches another site's file, and never serves a name another site here already has. The app's answer is not
// trusted: every name is checked again before it reaches a file or a command, and no shell is used.
import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SITES = "/etc/nginx/sites-enabled";
const SITE = "/etc/nginx/sites-available/billing-domains";
const WEBROOT = "/var/www/billing-acme";
const LIVE = "/etc/letsencrypt/live";
const STATE = "/var/lib/billing-domains/state.json";
const PORTS = [3101, 3102];
const CERT = "billing-addr-";            // our certificates' names, so only ours are ever removed
const RETRY_MS = 60 * 60_000;            // after a refused certificate: Let's Encrypt allows 5 failures an hour per name
const MAX_NEW = 10;                      // new certificates per run

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?=.{4,253}$)(?:${LABEL}\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$`);
export const validHost = (h) => typeof h === "string" && HOST.test(h);

/** The names other nginx sites serve: [exact names, wildcard endings]. */
export function namesIn(conf) {
  const out = new Set();
  for (const m of conf.replace(/#.*$/gm, "").matchAll(/\bserver_name\s+([^;]+);/g)) for (const n of m[1].trim().split(/\s+/)) out.add(n.toLowerCase());
  return out;
}

/** Our nginx file. `hosts`: all that point here; `certs`: those with a certificate. */
export function siteFile(hosts, certs) {
  if (!hosts.every(validHost)) throw new Error("bad host name");
  const head = "# Written by domains-runner.mjs (docs/45) — changes here are overwritten.\n";
  if (!hosts.length) return head;
  const plain = `server {
    listen 80;
    listen [::]:80;
    server_name ${hosts.join("\n        ")};
    location ^~ /.well-known/acme-challenge/ { root ${WEBROOT}; default_type text/plain; }
    location / { return 301 https://$host$request_uri; }
}
`;
  return head + plain + hosts.filter((h) => certs.has(h)).map((h) => `server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name ${h};
    ssl_certificate ${LIVE}/${CERT}${h}/fullchain.pem;
    ssl_certificate_key ${LIVE}/${CERT}${h}/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    include /etc/nginx/snippets/billing-app.conf;
}
`).join("");
}

/** Why an address doesn't reach this server, or null. `a` / `aaaa`: what DNS says; `mine`: this server's addresses. */
export function dnsProblem(a, aaaa, mine, ip) {
  if (!a.length && !aaaa.length) return `No DNS record yet: add an A record pointing to ${ip}`;
  const wrong = [...a, ...aaaa].filter((x) => !mine.has(x));
  if (!wrong.length) return null;
  if (!a.some((x) => mine.has(x))) return `Points to ${wrong.join(", ")}, not this server (${ip}). On Cloudflare choose "DNS only"`;
  return `Also points to ${wrong.join(", ")}: remove that ${wrong.some((x) => x.includes(":")) ? "AAAA" : "A"} record`;
}

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 180_000, maxBuffer: 4e6 }, (e, stdout, stderr) => resolve({ ok: !e, out: `${stdout}${stderr}` })));
const say = (m) => console.log(`[addresses] ${m}`);

async function app(method, body) {
  let last;
  for (const p of PORTS) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/cron/addresses`, { method, headers: { authorization: `Bearer ${process.env.JOB_RUNNER_SECRET}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
      if (r.ok) return await r.json();
      last = new Error(`the app answered ${r.status}`);
    } catch (e) { last = e; }
  }
  throw last;
}

function myAddresses() {
  const all = Object.values(os.networkInterfaces()).flat().filter((x) => x && !x.internal).map((x) => x.address);
  const priv = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cde])/i;
  const open = all.filter((x) => !priv.test(x));
  const ip = process.env.SERVER_IP || open.find((x) => !x.includes(":"));
  return { ip, mine: new Set([...open, ...(ip ? [ip] : [])]) };
}

/** Adds `*.<base>` → this server when Cloudflare has no such record. Returns a problem to show, or null. */
export async function ensureWildcard(base, ip, token, call = fetch) {
  const api = async (p, init) => {
    const r = await call(`https://api.cloudflare.com/client/v4${p}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(20_000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error(`Cloudflare: ${j.errors?.[0]?.message ?? `error ${r.status}`}`);
    return j.result;
  };
  try {
    const [zone] = await api(`/zones?name=${encodeURIComponent(base)}`);
    if (!zone) return `Cloudflare: the token can't see ${base}`;
    const found = await api(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(`*.${base}`)}`);
    const at = found.filter((r) => ["A", "AAAA", "CNAME"].includes(r.type));
    if (!at.length) {
      await api(`/zones/${zone.id}/dns_records`, { method: "POST", body: JSON.stringify({ type: "A", name: `*.${base}`, content: ip, proxied: false, ttl: 300, comment: "Billing app: companies' subdomains" }) });
      say(`added the DNS record *.${base} → ${ip}`);
      return null;
    }
    const ours = at.find((r) => r.type === "A" && r.content === ip);
    if (!ours) return `Cloudflare already has *.${base} → ${at[0].content}: change it to ${ip} there`;
    return ours.proxied ? `On Cloudflare set *.${base} to "DNS only"` : null;
  } catch (e) { return e.message; }
}

const resolver = new Resolver({ timeout: 4000, tries: 2 });
resolver.setServers(["1.1.1.1", "8.8.8.8"]); // not this machine's cache: a record added a minute ago should be seen
const NONE = new Set(["ENODATA", "ENOTFOUND"]);
const look = (m, h) => resolver[m](h).catch((e) => { if (NONE.has(e.code)) return []; throw e; });

/** Does the app answer on this address here, with a certificate browsers accept? */
const works = (host) => new Promise((resolve) => {
  const req = https.get({ host: "127.0.0.1", servername: host, path: "/api/health", headers: { host }, timeout: 10_000 }, (r) => { r.resume(); resolve(r.statusCode === 200 ? null : `The site answered ${r.statusCode}`); });
  req.on("timeout", () => req.destroy(new Error("no answer")));
  req.on("error", (e) => resolve(`HTTPS check failed: ${e.message}`));
});

/** Writes our file; keeps the old one when nginx refuses the new. */
async function apply(text) {
  const link = path.join(SITES, "billing-domains");
  const old = fs.existsSync(SITE) ? fs.readFileSync(SITE, "utf8") : null;
  const linked = fs.existsSync(link);
  if (old === text && linked) return;
  fs.writeFileSync(SITE, text, { mode: 0o644 });
  if (!linked) { fs.rmSync(link, { force: true }); fs.symlinkSync(SITE, link); }
  const t = await run("nginx", ["-t"]);
  if (!t.ok) {
    if (old === null || !linked) fs.rmSync(link, { force: true });
    if (old === null) fs.rmSync(SITE, { force: true }); else fs.writeFileSync(SITE, old);
    throw new Error(`nginx refused the new file, the old one is back: ${t.out.trim().slice(-600)}`);
  }
  const r = await run("systemctl", ["reload", "nginx"]);
  if (!r.ok) throw new Error(`nginx reload: ${r.out.trim().slice(-300)}`);
}

async function main() {
  if (!process.env.JOB_RUNNER_SECRET) throw new Error("JOB_RUNNER_SECRET is not set in /etc/billing/billing.env");
  const { baseDomain, hosts: wanted } = await app("GET");
  const { ip, mine } = myAddresses();
  if (!ip) throw new Error("this server's public address is unknown: set SERVER_IP in /etc/billing/billing.env");
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.mkdirSync(WEBROOT, { recursive: true, mode: 0o755 });
  let tried = {};
  try { tried = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { /* first run */ }

  const problems = new Map();
  const subs = wanted.filter((w) => w.kind === "subdomain");
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const wildcard = subs.length && token && validHost(baseDomain) ? await ensureWildcard(baseDomain, ip, token) : null;
  if (wildcard) say(wildcard);

  const others = new Set();
  for (const f of fs.readdirSync(SITES)) if (f !== "billing-domains") for (const n of namesIn(fs.readFileSync(path.join(SITES, f), "utf8"))) others.add(n);
  const hasCert = (h) => fs.existsSync(`${LIVE}/${CERT}${h}/fullchain.pem`);

  const serve = [];
  await Promise.all(wanted.map(async ({ host, kind }) => {
    if (!validHost(host)) return problems.set(host, "Not a valid address");
    // nginx's default table holds names up to about this long; one longer name would make it refuse the whole file
    if (host.length > 46) return problems.set(host, "The address is too long for this server (46 letters at most)");
    if (others.has(host)) return problems.set(host, "Another site on this server already uses this address");
    let p;
    try { p = dnsProblem(await look("resolve4", host), await look("resolve6", host), mine, ip); } catch (e) { p = `Couldn't look up its DNS (${e.code ?? e.message}): trying again`; }
    if (p) problems.set(host, kind === "subdomain" && wildcard ? wildcard : p);
    // an address that already has its certificate stays served while its DNS is unclear
    if (!p || hasCert(host)) serve.push(host);
  }));
  serve.sort();

  const certs = () => new Set(serve.filter(hasCert));
  await apply(siteFile(serve, certs()));

  const need = serve.filter((h) => !hasCert(h) && !(tried[h] && Date.now() - tried[h].at < RETRY_MS));
  for (const h of need.slice(0, MAX_NEW)) {
    say(`getting a certificate for ${h}`);
    const r = await run("certbot", ["certonly", "--webroot", "-w", WEBROOT, "-d", h, "--cert-name", CERT + h, "--non-interactive", "--agree-tos", "--keep-until-expiring", "--deploy-hook", "systemctl reload nginx"]);
    if (r.ok && hasCert(h)) { delete tried[h]; continue; }
    const why = /Detail: (.+)/.exec(r.out)?.[1] ?? r.out.trim().split("\n").pop() ?? "unknown error";
    tried[h] = { at: Date.now(), error: `No certificate: ${why.slice(0, 300)}. Tried again after an hour` };
    say(`${h}: ${tried[h].error}`);
  }
  await apply(siteFile(serve, certs()));

  const results = await Promise.all(wanted.map(async ({ host }) => {
    let error = problems.get(host) ?? null;
    if (!error) error = hasCert(host) ? await works(host) : tried[host]?.error ?? "Waiting for its certificate";
    return { host, live: !error, error };
  }));
  await app("POST", { results });

  // certificates of addresses no company has any more (ours only, and only after the app answered)
  const keep = new Set(wanted.map((w) => CERT + w.host));
  for (const d of fs.existsSync(LIVE) ? fs.readdirSync(LIVE) : []) {
    if (d.startsWith(CERT) && !keep.has(d)) { say(`removing the certificate of ${d.slice(CERT.length)}`); await run("certbot", ["delete", "--cert-name", d, "--non-interactive"]); }
  }
  const names = new Set(wanted.map((w) => w.host));
  for (const h of Object.keys(tried)) if (!names.has(h)) delete tried[h];
  fs.writeFileSync(STATE, JSON.stringify(tried));
  say(`${results.filter((r) => r.live).length} of ${results.length} working`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main().catch((e) => { console.error(`[addresses] ${e.message}`); process.exit(1); });
