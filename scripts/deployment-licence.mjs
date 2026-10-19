// pnpm deployment:licence --to "<customer>" [--max <n> | --unlimited] [--domain <their domain>]
// Prints a signed DEPLOYMENT_LICENCE for an installation of the website (docs/19 §12): how many companies it may hold.
// Signs with LICENCE_PRIVATE_KEY (env, or the line in the file named by --keys, e.g. ~/quikpair-licence-keys.env).
// Put the printed value in that installation's environment as DEPLOYMENT_LICENCE. Never commit it with the key.
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const to = opt("to");
const unlimited = args.includes("--unlimited");
const max = unlimited ? null : Number(opt("max") ?? 1);
const domain = opt("domain") ?? null;
const keysFile = opt("keys");
if (!to || (!unlimited && (!Number.isInteger(max) || max < 1))) {
  console.error('Usage: pnpm deployment:licence --to "Customer" [--max 1 | --unlimited] [--domain theirdomain.com] [--keys ~/quikpair-licence-keys.env]');
  process.exit(1);
}
const fromFile = keysFile ? readFileSync(keysFile.replace(/^~/, process.env.HOME), "utf8").match(/^LICENCE_PRIVATE_KEY=(.+)$/m)?.[1] : undefined;
const privateKey = (fromFile ?? process.env.LICENCE_PRIVATE_KEY ?? "").trim();
if (!privateKey) { console.error("No LICENCE_PRIVATE_KEY (env or --keys file)"); process.exit(1); }

const b64u = (b) => Buffer.from(b).toString("base64url");
const payload = { v: 1, kind: "deployment", issuedAt: new Date().toISOString(), issuedTo: to, maxBusinesses: max, domain };
const key = await crypto.subtle.importKey("pkcs8", Buffer.from(privateKey, "base64"), { name: "Ed25519" }, false, ["sign"]);
const body = Buffer.from(JSON.stringify(payload));
process.stdout.write(`${b64u(body)}.${b64u(await crypto.subtle.sign({ name: "Ed25519" }, key, body))}\n`);
