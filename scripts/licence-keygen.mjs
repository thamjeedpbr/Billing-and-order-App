// pnpm licence:keygen — the Ed25519 key pair for desktop licences (docs/19 §5). Run once.
//   LICENCE_PRIVATE_KEY → a secret on the website (Cloudflare: wrangler secret put LICENCE_PRIVATE_KEY) — never in git.
//   LICENCE_PUBLIC_KEY  → desktop/app.json "licencePublicKey" and the website's vars; it only verifies, safe to publish.
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const b64 = (buf) => Buffer.from(buf).toString("base64");
console.log(`LICENCE_PRIVATE_KEY=${b64(await crypto.subtle.exportKey("pkcs8", privateKey))}`);
console.log(`LICENCE_PUBLIC_KEY=${b64(await crypto.subtle.exportKey("raw", publicKey))}`);
