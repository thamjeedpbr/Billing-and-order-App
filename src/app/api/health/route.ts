import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";

// docs/10 — Cloudflare Health Check target; also the daily keep-alive ping that stops a free Supabase project from pausing.
// On a shop PC (hub) it also says which business it holds, so a counter falling back to it (docs/18 §7d) can tell it
// reached its own shop's PC and not some other machine on the Wi-Fi.
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const db = await getDb();
    if (isDesktop()) {
      const [b] = await db.$client<{ uid: string }[]>`select uid::text as uid from businesses order by id limit 1`;
      const [n] = await db.$client<{ v: string }[]>`select value as v from sync_meta where key = 'node'`.catch(() => []); // which PC it is (S1 …); W on setup D
      const pc = (await import("node:os")).hostname().replace(/\.local$/i, "").slice(0, 40);
      return Response.json({ ok: true, db: "up", at: new Date().toISOString(), hub: process.env.HOSTNAME === "0.0.0.0", business: b?.uid ?? null, node: n?.v ?? null, pc });
    }
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, db: "up", at: new Date().toISOString() });
  } catch (e) {
    console.error(e); // the driver message can carry host / user — never in the response
    return Response.json({ ok: false, db: "down" }, { status: 503 });
  }
}
