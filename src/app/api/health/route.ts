import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

// docs/10 — Cloudflare Health Check target; also the daily keep-alive ping that stops a free Supabase project from pausing.
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, db: "up", at: new Date().toISOString() });
  } catch (e) {
    console.error(e); // the driver message can carry host / user — never in the response
    return Response.json({ ok: false, db: "down" }, { status: 503 });
  }
}
