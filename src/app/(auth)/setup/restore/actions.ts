"use server";
import { headers } from "next/headers";
import { AppError } from "@/lib/errors";
import { clientIp, isLoopback } from "@/lib/desktop/hub-id";
import { isDesktop } from "@/lib/runtime";
import type { RestoreShop, RestoreSignIn } from "@/lib/services/pc-restore";

/**
 * docs/38 §14 — Restore a backup on a new PC. Nobody can sign in yet, so instead of a permission: only the desktop app,
 * only while it has no users, only from the PC itself (not a device on its Wi-Fi), never for a business of the website.
 */
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function guarded<T>(run: (origin: string) => Promise<T> | T): Promise<Result<T>> {
  try {
    const h = await headers();
    const ip = clientIp(h); // "" in development
    if (!isDesktop() || process.env.DESKTOP_SETUP === "direct" || (ip && !isLoopback(ip))) throw new AppError("Only on the shop PC itself");
    if (!(await (await import("@/lib/desktop/login")).desktopNeedsSetup())) throw new AppError("This PC already has a shop — restore from Settings › Backups");
    if ((await (await import("@/lib/desktop/licence-state")).desktopLicencePayload())?.cloud) throw new AppError("This business is on the website — the app downloads it by itself");
    return { ok: true, data: await run(`http://${h.get("host") ?? ""}`) };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    console.error("[restore]", e);
    return { ok: false, error: "Something went wrong" };
  }
}
const service = () => import("@/lib/services/pc-restore");

export async function startRestoreGoogle(): Promise<Result<{ url: string }>> {
  return guarded(async (origin) => ({ url: await (await service()).startRestoreSignIn(origin) }));
}
export async function restoreGoogleState(): Promise<Result<RestoreSignIn>> {
  return guarded(async () => (await service()).restoreSignInState());
}
export async function restoreGoogleShops(): Promise<Result<RestoreShop[]>> {
  return guarded(async () => (await service()).restoreShops());
}
export async function fetchRestoreGoogle(id: string): Promise<Result<{ file: string }>> {
  return guarded(async () => ({ file: await (await service()).fetchRestoreFile(String(id)) }));
}
