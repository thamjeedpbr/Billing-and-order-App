import "server-only";
import { platformSettings } from "@/lib/platform-settings";

/**
 * docs/31 §A4 — the Google client the website signs in with for backups to a company's Google Drive: a "Web
 * application" client (Super admin › Google Drive backups). Scope `drive.file`: only the files Quikpair makes there.
 */
export const GDRIVE_CALLBACK = "/api/backups/google/callback";

export async function gdriveWebClient(): Promise<{ id: string; secret: string } | null> {
  const p = await platformSettings(["gdrive.web_client_id", "gdrive.web_client_secret"]);
  const id = p["gdrive.web_client_id"], secret = p["gdrive.web_client_secret"];
  return id && secret ? { id, secret } : null;
}

/** The address Google sends the person back to: APP_URL, else the origin of the request. */
export const gdriveRedirectUri = (origin: string) => `${(process.env.APP_URL ?? "").replace(/\/+$/, "") || origin}${GDRIVE_CALLBACK}`;
