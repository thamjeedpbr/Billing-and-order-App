"use server";
import { inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { seal } from "@/lib/db/secret-box";
import { gdriveClientForPcs, platformSettings, PLATFORM_SETTINGS, PLATFORM_SETTING_KEYS, storedPlatformSettings } from "@/lib/platform-settings";
import { knowsClient } from "@/lib/desktop/gdrive";
import { gdriveRedirectUri, gdriveWebClient } from "@/lib/files/gdrive-web";
import { sendOtpOnWhatsapp } from "@/lib/store/otp-sender";
import { ANDROID_PACKAGE, firebaseApp, firebaseProblem, serviceAccount } from "@/lib/fcm";
import { logPlatform } from "@/lib/db/log";
import { isMailProvider, MAIL_PROVIDERS, sendMail } from "@/lib/mail/send";
import { testMail } from "@/lib/mail/templates";

/**
 * Super admin › Integrations (docs/27 §7e): what each platform setting is and where it comes from — set here, from the
 * server's environment, or not set. A secret is never sent back, only its last four characters.
 */
export type PlatformSettingView = {
  key: string; group: string; label: string; secret: boolean; placeholder: string; env: string;
  source: "here" | "server" | "none"; value: string | null; tail: string | null; updatedAt: string | null;
};

const tailOf = (v: string) => (v.length > 8 ? v.slice(-4) : null);

export async function platformSettingsView(): Promise<PlatformSettingView[]> {
  await requireSuperAdmin();
  const stored = await storedPlatformSettings();
  return PLATFORM_SETTINGS.map((d) => {
    const row = stored.get(d.key);
    const env = process.env[d.env] ?? "";
    const source = row ? "here" : env ? "server" : "none";
    // a sealed secret: keep its last four characters readable in a separate note when saved (below), never the value
    const tail = d.secret ? (row ? (row.value.split("|")[1] ?? null) : env ? tailOf(env) : null) : null;
    const value = d.secret ? null : row ? row.value : env || null;
    return { key: d.key, group: d.group, label: d.label, secret: d.secret, placeholder: d.placeholder, env: d.env, source, value, tail, updatedAt: row ? row.updatedAt.toISOString() : null };
  });
}

/**
 * Save: `values[key]` = a new value, "" = clear it here (back to the server's setting), absent = keep. Secrets are
 * sealed; the stored text is `<sealed>|<last four>` so the screen can say which one is saved without opening it.
 */
export const savePlatformSettings = superAction({
  schema: z.object({ values: z.record(z.string(), z.string().max(20_000)) }),
  run: async ({ values }, session) => {
    const keys = Object.keys(values).filter((k) => PLATFORM_SETTING_KEYS.has(k));
    if (!keys.length) throw new AppError("Nothing to save");
    const clear: string[] = [];
    const set: Array<{ key: string; value: string; isSecret: boolean }> = [];
    for (const k of keys) {
      const d = PLATFORM_SETTINGS.find((x) => x.key === k)!;
      let v = values[k]!.trim();
      if (!v) { clear.push(k); continue; }
      if (d.key === "firebase.app") {
        const a = firebaseApp(v);
        if (!a) throw new AppError(`This isn't google-services.json for the Android app ${ANDROID_PACKAGE}. Download it again from Firebase and paste everything in it`, `values.${k}`);
        set.push({ key: k, value: JSON.stringify(a), isSecret: false }); continue;
      }
      if (d.key === "firebase.service_account") {
        const a = serviceAccount(v);
        if (!a) throw new AppError("This isn't a service account key. In Firebase: Project settings › Service accounts › Generate new private key, and paste everything in that file", `values.${k}`);
        v = JSON.stringify({ type: "service_account", project_id: a.projectId, client_email: a.clientEmail, private_key: a.privateKey });
        set.push({ key: k, value: `${await seal(v)}|${a.projectId}`, isSecret: true }); continue;
      }
      if (v.length > 2000) throw new AppError(`${d.label}: too long`, `values.${k}`);
      if (/\s/.test(v) && d.key !== "whatsapp_otp.template" && d.key !== "mail.from_name") throw new AppError(`${d.label}: no spaces`, `values.${k}`);
      if (d.key === "mail.provider" && !isMailProvider(v)) throw new AppError(`Pick one of: ${MAIL_PROVIDERS.map((p) => p.key).join(", ")}`, `values.${k}`);
      if ((d.key === "mail.from_email" || d.key === "mail.reply_to") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new AppError("An email address, like no-reply@quikpair.com", `values.${k}`);
      if (d.key === "whatsapp_otp.phone_number_id" && !/^\d{6,30}$/.test(v)) throw new AppError("The phone number ID is the long number Meta shows (digits only), not the phone number", `values.${k}`);
      if (d.key === "whatsapp_otp.language" && !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(v)) throw new AppError("A language code like en or en_US", `values.${k}`);
      if ((d.key === "gdrive.client_id" || d.key === "gdrive.web_client_id") && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) throw new AppError("The client ID ends in .apps.googleusercontent.com — copy it from Google Cloud", `values.${k}`);
      set.push({ key: k, value: d.secret ? `${await seal(v)}|${tailOf(v) ?? ""}` : v, isSecret: d.secret });
    }
    await withBusiness(null, async () => {
      const db = await getControlDb();
      await db.transaction(async (tx) => {
        if (clear.length) await tx.delete(s.platformSettings).where(inArray(s.platformSettings.key, clear));
        for (const r of set) {
          await tx.insert(s.platformSettings).values({ ...r, updatedBy: session.user.id, updatedAt: new Date() })
            .onConflictDoUpdate({ target: s.platformSettings.key, set: { value: r.value, isSecret: r.isSecret, updatedBy: session.user.id, updatedAt: sql`now()` } });
        }
        // which settings changed, never their values
        await logPlatform(tx, { businessId: 0, userId: session.user.id, entity: "platform_settings", entityId: 0, action: "updated", changes: { set: set.map((r) => r.key), cleared: clear } });
      });
    });
    revalidatePath("/admin/integrations");
    revalidatePath("/admin/google-drive");
    return { saved: set.length, cleared: clear.length };
  },
});

/** Send a test sign-in code ("123456") from the platform number, to check the WhatsApp settings. */
export const sendTestOtp = superAction({
  schema: z.object({ phone: z.string().trim().min(6).max(30) }),
  run: async ({ phone }) => {
    // the platform has no country of its own: the number must carry its country code
    const e164 = phone.startsWith("+") ? `+${phone.replace(/\D/g, "")}` : null;
    if (!e164 || !/^\+\d{8,15}$/.test(e164)) throw new AppError("Type the number with its country code, like +91 98470 12345", "phone");
    const r = await sendOtpOnWhatsapp(e164, "123456");
    if (r.ok) return { sent: true, messageId: r.messageId };
    if (r.reason === "not_configured") throw new AppError("Fill in the phone number ID and access token first, and save.");
    if (r.reason === "not_on_whatsapp") throw new AppError("That number isn't on WhatsApp.", "phone");
    throw new AppError(`WhatsApp said: ${(r.error ?? "error").slice(0, 200)}`);
  },
});

/** Send a test email with the saved mail settings (Super admin › Integrations › Email). */
export const sendTestEmail = superAction({
  schema: z.object({ to: z.string().trim().toLowerCase().email("Type an email address") }),
  run: async ({ to }) => {
    const r = await sendMail(testMail(to));
    if (r.ok) return { sent: true, messageId: r.messageId };
    if (r.reason === "not_configured") throw new AppError("Fill in the API key and from email first, and save.");
    throw new AppError(`The mail service said: ${(r.error ?? r.reason).slice(0, 240)}`);
  },
});

/** Super admin › Integrations › Android app messages: do the two files belong together, and does Firebase take them? Sends nothing. */
export const checkFirebase = superAction({
  schema: z.object({}),
  run: async () => {
    const p = await platformSettings(["firebase.app", "firebase.service_account"]), a = firebaseApp(p["firebase.app"] ?? ""), k = serviceAccount(p["firebase.service_account"] ?? "");
    if (!a || !k) throw new AppError("Paste both files first, and save.");
    if (a.projectId !== k.projectId) throw new AppError(`The two files are from different Firebase projects (${a.projectId} and ${k.projectId}). Use two files from the same one.`);
    const wrong = await firebaseProblem(k);
    if (wrong) throw new AppError(wrong);
    return { ok: true };
  },
});

/** Super admin › Google Drive backups: does Google know the saved client? Nothing is signed in and nothing is sent to shops. */
export const checkGdriveClient = superAction({
  schema: z.object({}),
  run: async () => {
    const c = await gdriveClientForPcs();
    if (!c) throw new AppError("Fill in the client ID and the client secret first, and save.");
    const r = await knowsClient(c).catch(() => null);
    if (r === null) throw new AppError("Google can't be reached right now — try again in a minute.");
    if (!r.ok) throw new AppError(r.error);
    return { ok: true };
  },
});

/** Super admin › Google Drive backups › website: does Google know the web client, with our redirect address? */
export const checkGdriveWebClient = superAction({
  schema: z.object({}),
  run: async () => {
    const c = await gdriveWebClient();
    if (!c) throw new AppError("Fill in the client ID and the client secret first, and save.");
    const r = await knowsClient(c, { redirectUri: gdriveRedirectUri("") }).catch(() => null);
    if (r === null) throw new AppError("Google can't be reached right now — try again in a minute.");
    if (!r.ok) throw new AppError(r.error);
    return { ok: true };
  },
});
