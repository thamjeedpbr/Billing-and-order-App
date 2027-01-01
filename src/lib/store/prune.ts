import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

/**
 * docs/27 §6 — the daily `store_prune` job, run in the control database and in every business database of its own
 * (/api/cron): sign-in codes older than 7 days (they live 5 minutes; the week keeps the per-number and daily counts
 * honest), customer sign-ins signed out or expired more than 30 days ago, and what phones were told about orders and repairs (3 days) and which phone got which offer (60 days; the offer keeps its counts).
 */
export async function pruneStore(now = new Date()): Promise<{ codes: number; sessions: number }> {
  const db = await getDb();
  const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const month = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const codes = await db.execute(sql`delete from ecom_otp_requests where created_at < ${week}`);
  const sessions = await db.execute(sql`delete from ecom_customer_sessions where revoked_at < ${month} or expires_at < ${month}`);
  await db.execute(sql`delete from order_pushes where created_at < ${new Date(now.getTime() - 3 * 86_400_000).toISOString()}`);
  await db.execute(sql`delete from repair_pushes where created_at < ${new Date(now.getTime() - 3 * 86_400_000).toISOString()}`);
  await db.execute(sql`delete from offer_sends where created_at < ${new Date(now.getTime() - 60 * 86_400_000).toISOString()}`);
  return { codes: Number((codes as { count?: number }).count ?? 0), sessions: Number((sessions as { count?: number }).count ?? 0) };
}
