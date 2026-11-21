"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { backTo, findClient, issueCode, readTicket } from "@/lib/mcp/oauth";
import { redirectMatches } from "@/lib/mcp/oauth-rules";
import { consentBlocker } from "@/lib/mcp/consent";

/**
 * docs/26 slice 2 — Approve / Deny on the consent page (/ai/connect). Everything is checked again here — the signed
 * ticket, the client and its redirect address, the signed-in user and their right to connect — and the access granted
 * is never more than the app asked for. Then the browser goes back to the AI app with a one-use code (or access_denied).
 */
async function issuer() {
  const fromEnv = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

export async function decideConsent(formData: FormData) {
  const raw = String(formData.get("t") ?? "");
  const t = await readTicket(raw);
  if (!t) redirect("/ai/connect?expired=1");
  const client = await findClient(t.c);
  if (!client || !redirectMatches(client.redirectUris, t.r)) redirect("/ai/connect?expired=1");
  const iss = await issuer();
  if (formData.get("decision") !== "approve") {
    // an app that never signed in here doesn't get the browser back on a "no" (open-redirect guard, see /oauth/authorize)
    if (!client.lastUsedAt) redirect("/ai/connect?denied=1");
    redirect(backTo(t.r, { error: "access_denied", error_description: "The user did not allow the connection", state: t.st, iss }));
  }

  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/ai/connect?t=${raw}`)}`);
  if (consentBlocker(session)) redirect(`/ai/connect?t=${encodeURIComponent(raw)}`); // the page says why
  const access = formData.get("access") === "write" && t.a === "write" ? "write" : "read";
  const code = await issueCode(t, { businessId: session.business!.id, userId: session.user.id, authUserId: session.user.authUserId }, access);
  redirect(backTo(t.r, { code, state: t.st, iss }));
}
