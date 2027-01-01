"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box } from "@/components/admin/ui";
import { checkFirebase, savePlatformSettings, sendTestEmail, sendTestOtp, type PlatformSettingView } from "@/lib/services/platform-settings-admin";

const GROUPS: Array<{ key: string; title: string; hint: string }> = [
  { key: "otp", title: "WhatsApp sign-in codes", hint: "The platform's WhatsApp Business number that sends shop-front customers their sign-in code (every shop shares it). The template must be an approved Authentication template." },
  { key: "webhook", title: "WhatsApp delivery updates", hint: "Meta calls this address when a code could not be delivered, so the customer is told at once." },
  { key: "mail", title: "Email", hint: "Sends the welcome email to a new company's owner, plan-ending reminders (30, 15, 7, 5, 3, 2, 1 and 0 days before) and password-reset links. Provider: brevo. The from email must be a verified sender in the provider's account." },
  { key: "youtube", title: "Video evidence — YouTube", hint: "The Google OAuth client (YouTube Data API v3 on) that shops connect their own channel through, and the platform channel shops use when they don't connect one. Redirect URI: <app address>/api/video/google/callback. Videos are uploaded unlisted. Save the client, then connect your own channel below." },
  { key: "firebase", title: "Android app messages — Firebase", hint: "New orders ring on the Android app while it is closed. In your Firebase project, add an Android app with the package name com.quikpair.billing and download google-services.json. Then Project settings › Service accounts › Generate new private key. Paste both files here, save, and check." },
];

function Source({ r }: { r: PlatformSettingView }) {
  if (r.source === "here") return <span className="rounded bg-brand-soft px-1.5 text-[11.5px] font-semibold text-brand">Set here</span>;
  if (r.source === "server") return <span className="rounded border border-line bg-zebra px-1.5 text-[11.5px] font-semibold text-ink-soft" title={r.env}>From the server</span>;
  return <span className="rounded bg-stop-soft px-1.5 text-[11.5px] font-semibold text-stop">Not set</span>;
}

/** The settings, by group. A secret shows only its last four characters; typing replaces it; Clear goes back to the server's setting. */
export function IntegrationsForm({ rows, webhookUrl, youtubeChannel }: { rows: PlatformSettingView[]; webhookUrl: string; youtubeChannel: string | null }) {
  const router = useRouter();
  const [vals, setVals] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState("");
  const [testing, setTesting] = useState(false);
  const [mailTo, setMailTo] = useState("");
  const [mailing, setMailing] = useState(false);
  const [checking, setChecking] = useState(false);
  const dirty = Object.keys(vals).length > 0;
  const youtubeReady = ["youtube.client_id", "youtube.client_secret"].every((k) => rows.some((r) => r.key === k && r.source !== "none"));
  // Google sends the Super admin back here with what happened (/api/video/google/callback)
  useEffect(() => {
    const u = new URL(window.location.href);
    const msg = u.searchParams.get("video");
    if (!msg) return;
    u.searchParams.delete("video");
    window.history.replaceState(null, "", u);
    toast(msg, msg.startsWith("Platform channel connected") ? undefined : "error");
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty) return;
    setBusy(true); setErrors({});
    const r = await savePlatformSettings({ values: vals });
    setBusy(false);
    if (!r.ok) {
      const fe = r.error.fieldErrors ?? {};
      setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k.replace(/^values\./, ""), v ?? []])));
      toast(r.error.message, "error");
      return;
    }
    toast("Saved"); setVals({}); router.refresh();
  };
  const test = async () => {
    setTesting(true);
    const r = await sendTestOtp({ phone });
    setTesting(false);
    if (r.ok) toast("Test code sent: 123456"); else toast(r.error.fieldErrors?.phone?.[0] ?? r.error.message, "error");
  };

  const firebaseReady = ["firebase.app", "firebase.service_account"].every((k) => rows.some((r) => r.key === k && r.source !== "none"));
  const checkMessages = async () => {
    setChecking(true);
    const r = await checkFirebase({});
    setChecking(false);
    if (r.ok) toast("Firebase works. Tablets can now switch on messages"); else toast(r.error.message, "error");
  };

  const testEmail = async () => {
    setMailing(true);
    const r = await sendTestEmail({ to: mailTo });
    setMailing(false);
    if (r.ok) toast(`Test email sent to ${mailTo}`); else toast(r.error.fieldErrors?.to?.[0] ?? r.error.message, "error");
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-3.5" data-hotkey-form>
      <div className="grid gap-3.5 lg:grid-cols-2">
        {GROUPS.map((g) => (
          <Box key={g.key} title={g.title} pad>
            <p className="-mt-1 mb-2 text-[12.5px] text-ink-soft">{g.hint}</p>
            <div className="flex flex-col gap-2.5">
              {rows.filter((r) => r.group === g.key).map((r) => (
                <Field key={r.key} label={r.label} error={errors[r.key]}>
                  <div className="flex items-center gap-2">
                    <Input
                      type={r.secret ? "password" : "text"} autoComplete="off" spellCheck={false} className="font-mono"
                      value={vals[r.key] ?? (r.secret ? "" : r.value ?? "")}
                      placeholder={r.secret ? (r.tail ? `•••••••••••• ${r.tail} — type to replace` : r.source !== "none" ? "•••••••••••• — type to replace" : r.placeholder) : r.placeholder}
                      onChange={(e) => setVals((v) => ({ ...v, [r.key]: e.target.value }))}
                    />
                    <Source r={r} />
                    {r.source === "here" && <button type="button" className="shrink-0 text-[12.5px] font-medium text-accent" title={`Use the server's ${r.env} again`} onClick={() => setVals((v) => ({ ...v, [r.key]: "" }))}>Clear</button>}
                  </div>
                </Field>
              ))}
              {g.key === "otp" && (
                <div className="mt-1 flex items-end gap-2 border-t border-line-soft pt-2.5">
                  <Field label="Send a test code to"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98470 12345" /></Field>
                  <Button type="button" variant="secondary" disabled={testing || !phone.trim() || dirty} title={dirty ? "Save first" : undefined} onClick={test}>{testing ? "Sending…" : "Send"}</Button>
                </div>
              )}
              {g.key === "mail" && (
                <div className="mt-1 flex items-end gap-2 border-t border-line-soft pt-2.5">
                  <Field label="Send a test email to"><Input type="email" value={mailTo} onChange={(e) => setMailTo(e.target.value)} placeholder="you@example.com" /></Field>
                  <Button type="button" variant="secondary" disabled={mailing || !mailTo.trim() || dirty} title={dirty ? "Save first" : undefined} onClick={testEmail}>{mailing ? "Sending…" : "Send"}</Button>
                </div>
              )}
              {g.key === "firebase" && (
                <div className="mt-1 flex items-center border-t border-line-soft pt-2.5">
                  <Button type="button" variant="secondary" disabled={!firebaseReady || checking || dirty} title={dirty ? "Save first" : !firebaseReady ? "Save both files first" : undefined} onClick={checkMessages}>{checking ? "Checking…" : "Check"}</Button>
                </div>
              )}
              {g.key === "youtube" && (
                <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5">
                  <span className="text-[13px]">{youtubeChannel !== null ? <>Your channel is <b>connected</b>{youtubeChannel && <> ({youtubeChannel})</>}</> : "Your channel is not connected"}</span>
                  <Button type="button" variant="secondary" className="ml-auto" disabled={!youtubeReady || dirty} title={dirty ? "Save first" : !youtubeReady ? "Save the client ID and secret first" : undefined} onClick={() => window.location.assign("/api/video/google/start?for=platform")}>{youtubeChannel !== null ? "Connect again" : "Connect YouTube channel"}</Button>
                </div>
              )}
              {g.key === "webhook" && (
                <Field label="Webhook address" hint="Meta app › WhatsApp › Configuration › Webhook; subscribe to messages">
                  <Input readOnly value={webhookUrl} className="font-mono text-[12.5px]" onFocus={(e) => e.currentTarget.select()} />
                </Field>
              )}
            </div>
          </Box>
        ))}
      </div>
      <p className="text-[12.5px] text-ink-soft">Database addresses, Supabase keys, the encryption key and the licence key stay on the server: they are needed before this screen can be read. The map routing server is part of the app build (NEXT_PUBLIC_OSRM_URL).</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" disabled={!dirty || busy} onClick={() => { setVals({}); setErrors({}); }}>Cancel</Button>
        <Button type="submit" disabled={!dirty || busy} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}
