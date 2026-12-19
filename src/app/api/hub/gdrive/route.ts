import { isDesktop } from "@/lib/runtime";
import { clientIp, isLoopback } from "@/lib/desktop/hub-id";

/**
 * docs/38 §5c — Google sends the PC's browser back here after the shop signed in to Google Drive
 * (`http://127.0.0.1:<port>/api/hub/gdrive?code=&state=`). No session: the browser isn't the app. The one-time state
 * (and the PKCE verifier kept on the PC) is what makes it safe; only a request from this PC itself is taken.
 */
export const dynamic = "force-dynamic";

const page = (ok: boolean, message: string) => new Response(`<!doctype html><html><head><meta charset="utf-8"><title>Quikpair — Google Drive</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:15px system-ui,sans-serif;background:#f4f7fb;color:#0f1b2d;display:grid;place-items:center;min-height:100vh;margin:0}
.c{background:#fff;border:1px solid #dbe3ee;border-left:5px solid ${ok ? "#1d5fd1" : "#c62828"};border-radius:10px;padding:22px 26px;max-width:440px}
h1{font-size:18px;margin:0 0 8px}p{margin:6px 0;color:#41526b}</style></head>
<body><div class="c"><h1>${ok ? "✓ Google Drive is connected" : "Google Drive is not connected"}</h1><p>${message.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>
<p>You can close this window and go back to Quikpair.</p></div></body></html>`, { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });

export async function GET(req: Request) {
  if (!isDesktop() || process.env.DESKTOP_SETUP === "direct") return new Response("not found", { status: 404 });
  const ip = clientIp(req.headers); // the socket's address (scripts/desktop-entry.cjs); "" in development
  if (ip && !isLoopback(ip)) return new Response("forbidden", { status: 403 });
  const u = new URL(req.url);
  const { finishGdriveSignIn, pcBusinessId } = await import("@/lib/services/pc-backup");
  const bid = await pcBusinessId();
  const q = { state: u.searchParams.get("state"), code: u.searchParams.get("code"), error: u.searchParams.get("error") };
  // no shop on this PC yet: the first screen's Restore a backup (docs/38 §14)
  const r = bid ? await finishGdriveSignIn(bid, q) : await (await import("@/lib/services/pc-restore")).finishRestoreSignIn(q);
  return page(r.ok, r.message);
}
