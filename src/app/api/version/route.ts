// The build the server is running (next.config.ts → NEXT_PUBLIC_BUILD_ID). An open screen compares it with its own
// and shows "New version — Reload" when the website was updated under it (components/shell/NewVersionNotice).
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json({ build: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev" }, { headers: { "Cache-Control": "no-store" } });
}
