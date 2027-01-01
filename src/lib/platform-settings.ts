import "server-only";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { open } from "@/lib/db/secret-box";

/**
 * docs/27 §7e — platform-wide integration settings: set in Super admin › Integrations (control database,
 * `platform_settings`, secrets sealed), else the server's environment variable of the same meaning, so nothing breaks
 * before the screen is filled in. Read per call (never cached at module scope: a Worker isolate outlives a save).
 * Database addresses, Supabase keys, DB_CRED_KEY, the licence key and the app's own secrets are not here: they are
 * needed before this table can be read, or protect everything else.
 */
export const PLATFORM_SETTINGS = [
  { key: "whatsapp_otp.phone_number_id", env: "WHATSAPP_OTP_PHONE_NUMBER_ID", group: "otp", label: "Phone number ID", secret: false, placeholder: "e.g. 109844721150233" },
  { key: "whatsapp_otp.token", env: "WHATSAPP_OTP_TOKEN", group: "otp", label: "Access token", secret: true, placeholder: "The permanent system-user token" },
  { key: "whatsapp_otp.template", env: "WHATSAPP_OTP_TEMPLATE", group: "otp", label: "Template", secret: false, placeholder: "verification_code", fallback: "verification_code" },
  { key: "whatsapp_otp.language", env: "WHATSAPP_OTP_LANGUAGE", group: "otp", label: "Language", secret: false, placeholder: "en", fallback: "en" },
  { key: "whatsapp_webhook.app_secret", env: "WHATSAPP_APP_SECRET", group: "webhook", label: "App secret", secret: true, placeholder: "Meta app › Settings › Basic › App secret" },
  { key: "whatsapp_webhook.verify_token", env: "WHATSAPP_VERIFY_TOKEN", group: "webhook", label: "Verify token", secret: true, placeholder: "Any long random text; the same in Meta's webhook setup" },
  // docs/12 §6a — outgoing email (welcome, plan reminders, password reset): lib/mail/send.ts
  { key: "mail.provider", env: "MAIL_PROVIDER", group: "mail", label: "Provider", secret: false, placeholder: "brevo", fallback: "brevo" },
  { key: "mail.api_key", env: "MAIL_API_KEY", group: "mail", label: "API key", secret: true, placeholder: "Brevo › SMTP & API › API keys (xkeysib-…)" },
  { key: "mail.from_email", env: "MAIL_FROM_EMAIL", group: "mail", label: "From email", secret: false, placeholder: "no-reply@quikpair.com (a verified sender)" },
  { key: "mail.from_name", env: "MAIL_FROM_NAME", group: "mail", label: "From name", secret: false, placeholder: "Quikpair", fallback: "Quikpair" },
  { key: "mail.reply_to", env: "MAIL_REPLY_TO", group: "mail", label: "Reply-to email", secret: false, placeholder: "support@quikpair.com (optional)" },
  // docs/30 §4 — video evidence: the Google OAuth client and the platform's own YouTube channel (shops may use their own)
  { key: "youtube.client_id", env: "YOUTUBE_CLIENT_ID", group: "youtube", label: "Google OAuth client ID", secret: false, placeholder: "…apps.googleusercontent.com" },
  { key: "youtube.client_secret", env: "YOUTUBE_CLIENT_SECRET", group: "youtube", label: "Google OAuth client secret", secret: true, placeholder: "GOCSPX-…" },
  { key: "youtube.refresh_token", env: "YOUTUBE_REFRESH_TOKEN", group: "youtube", label: "Platform channel (refresh token)", secret: true, placeholder: "Filled in by “Connect the platform channel” below" },
  { key: "youtube.channel_id", env: "YOUTUBE_CHANNEL_ID", group: "youtube", label: "Platform channel ID", secret: false, placeholder: "UC… (filled in when connected)" },
  { key: "video.max_minutes", env: "VIDEO_MAX_MINUTES", group: "youtube", label: "Longest video (minutes)", secret: false, placeholder: "5", fallback: "5" },
  { key: "video.uploads_per_day", env: "VIDEO_UPLOADS_PER_DAY", group: "youtube", label: "Uploads a day per company (platform channel)", secret: false, placeholder: "20", fallback: "20" },
  // docs/38 §14 — shop PCs' backups to Google Drive: our "Desktop app" OAuth client, sent to each PC with its company check
  { key: "gdrive.client_id", env: "GDRIVE_CLIENT_ID", group: "gdrive", label: "Client ID", secret: false, placeholder: "…apps.googleusercontent.com" },
  { key: "gdrive.client_secret", env: "GDRIVE_CLIENT_SECRET", group: "gdrive", label: "Client secret", secret: true, placeholder: "GOCSPX-…" },
  // docs/31 §A4 — the website's own backups to Google Drive: a "Web application" OAuth client (the PCs' one above can't be used)
  { key: "gdrive.web_client_id", env: "GDRIVE_WEB_CLIENT_ID", group: "gdrive_web", label: "Client ID", secret: false, placeholder: "…apps.googleusercontent.com" },
  { key: "gdrive.web_client_secret", env: "GDRIVE_WEB_CLIENT_SECRET", group: "gdrive_web", label: "Client secret", secret: true, placeholder: "GOCSPX-…" },
  // docs/41 §7 — messages to the Android app with the app closed: two files from our Firebase project (lib/fcm.ts)
  { key: "firebase.app", env: "FIREBASE_APP", group: "firebase", label: "google-services.json", secret: false, placeholder: "Open the file, copy everything, paste it here" },
  { key: "firebase.service_account", env: "FIREBASE_SERVICE_ACCOUNT", group: "firebase", label: "Service account private key", secret: true, placeholder: "Open the .json file, copy everything, paste it here" },
] as const satisfies ReadonlyArray<{ key: string; env: string; group: string; label: string; secret: boolean; placeholder: string; fallback?: string }>;

export type PlatformSettingKey = (typeof PLATFORM_SETTINGS)[number]["key"];
export const PLATFORM_SETTING_KEYS = new Set<string>(PLATFORM_SETTINGS.map((d) => d.key));

const defOf = (key: PlatformSettingKey) => PLATFORM_SETTINGS.find((d) => d.key === key)!;

/** The stored rows (control database), keyed. */
export async function storedPlatformSettings(): Promise<Map<string, { value: string; isSecret: boolean; updatedAt: Date }>> {
  return withBusiness(null, async () => {
    const db = await getControlDb();
    const rows = await db.select().from(s.platformSettings);
    return new Map(rows.map((r) => [r.key, { value: r.value, isSecret: r.isSecret, updatedAt: r.updatedAt }]));
  });
}

/**
 * The values for these keys: the saved one (opened when secret), else the environment variable, else the default.
 * A sealed value that can't be opened (DB_CRED_KEY changed) counts as not set, so the environment still works.
 */
export async function platformSettings<K extends PlatformSettingKey>(keys: readonly K[]): Promise<Record<K, string | null>> {
  let stored: Map<string, { value: string; isSecret: boolean }>;
  try { stored = await storedPlatformSettings(); } catch { stored = new Map(); }
  const out = {} as Record<K, string | null>;
  for (const k of keys) {
    const d = defOf(k);
    const row = stored.get(k);
    let v: string | null = null;
    if (row?.value) {
      // a secret is stored as "<sealed>|<last four>" (platform-settings-admin.ts)
      try { v = row.isSecret ? await open(row.value.split("|")[0]!) : row.value; } catch { v = null; }
    }
    out[k] = v || process.env[d.env] || ("fallback" in d ? d.fallback : null) || null;
  }
  return out;
}

/**
 * docs/38 §14 — the Google Drive client every shop PC gets with its company check. null = none is set up (the PC
 * forgets the one it had); undefined = it couldn't be read just now (the PC keeps the one it has).
 */
export async function gdriveClientForPcs(): Promise<{ id: string; secret: string } | null | undefined> {
  try {
    const stored = await storedPlatformSettings();
    const id = stored.get("gdrive.client_id")?.value || process.env.GDRIVE_CLIENT_ID?.trim();
    if (!id) return null;
    const sealed = stored.get("gdrive.client_secret")?.value;
    const secret = sealed ? await open(sealed.split("|")[0]!) : process.env.GDRIVE_CLIENT_SECRET?.trim();
    return secret ? { id, secret } : null; // half filled in: not ready yet
  } catch { return undefined; }
}
