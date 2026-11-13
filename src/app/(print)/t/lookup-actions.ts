"use server";
import { businessForHost, withBusiness } from "@/lib/db/tenant";
import { getDb } from "@/lib/db/client";
import { findTrackToken } from "@/lib/services/repair";
import { allow, clientIp } from "@/lib/rate-limit";

/**
 * Public repair lookup (`/t`, modules/repair.md §8): the job number AND the last 4 digits of the customer's mobile give
 * that job's tracking link — nothing else (never a list, never by mobile alone: docs/25 D8). Rate-limited per address;
 * any miss gets the same answer. On a shop's own address (subdomain) only that shop's jobs are looked at.
 */
export async function lookupJobAction(jobNo: string, last4: string): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  if (!allow(`lookup:${await clientIp()}`, 8, 10 * 60_000)) return { ok: false, message: "Too many tries — please wait a few minutes or call the shop" };
  const shop = await businessForHost().catch(() => null);
  try {
    const token = await withBusiness(shop?.id ?? null, async () => findTrackToken(await getDb(), shop?.id ?? null, String(jobNo ?? ""), String(last4 ?? "")));
    return token ? { ok: true, token } : { ok: false, message: "No job found — check the job number on your receipt and the last 4 digits of your mobile." };
  } catch {
    return { ok: false, message: "No job found — check the job number on your receipt and the last 4 digits of your mobile." };
  }
}
