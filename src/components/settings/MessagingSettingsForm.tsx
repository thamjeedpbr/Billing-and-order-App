"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveWhatsappSettingsAction, sendTestWhatsappAction } from "@/app/(app)/settings/messaging/actions";
import { Button, Card, Checkbox, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { WA_EVENTS, WA_EVENT_LABEL, WA_EVENT_PARAMS, type WaEvent, type WaEventSetting } from "@/lib/services/whatsapp-settings";

type View = { enabled: boolean; phoneNumberId: string; hasToken: boolean; language: string; countryCode: string; linkBase: string; events: Record<WaEvent, WaEventSetting> };

/**
 * Settings › Messaging: WhatsApp Cloud API number + token, which events send a template automatically, and a test send.
 * While switched off the repair and rental screens keep their click-to-chat WhatsApp buttons only.
 */
export function MessagingSettingsForm({ initial, appUrl, hasKey }: { initial: View; appUrl: string; hasKey: boolean }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [phoneNumberId, setPhoneId] = useState(initial.phoneNumberId);
  const [token, setToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [language, setLanguage] = useState(initial.language);
  const [countryCode, setCountryCode] = useState(initial.countryCode);
  const [linkBase, setLinkBase] = useState(initial.linkBase);
  const [events, setEvents] = useState(initial.events);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [testTo, setTestTo] = useState("");
  const [testTemplate, setTestTemplate] = useState("hello_world");
  const [testLang, setTestLang] = useState("en_US");
  const [pending, start] = useTransition();
  const [testing, startTest] = useTransition();
  const setEv = (e: WaEvent, v: Partial<WaEventSetting>) => setEvents((x) => ({ ...x, [e]: { ...x[e], ...v } }));

  const save = () => start(async () => {
    const r = await saveWhatsappSettingsAction({ enabled, phoneNumberId, accessToken: token, clearToken, language, countryCode, linkBase, events });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); setToken(""); setClearToken(false); toast("Messaging settings saved"); router.refresh();
  });
  const test = () => startTest(async () => {
    const r = await sendTestWhatsappAction({ to: testTo, template: testTemplate, language: testLang });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(`Test message sent to ${r.data.to}`);
  });

  return (
    <form data-hotkey-form className="grid max-w-4xl gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Card>
        <h2>WhatsApp Cloud API</h2>
        <p className="mb-2 text-[12.5px] text-ink-soft">
          Messages go from your own WhatsApp Business number through Meta&apos;s Cloud API, using message templates you get approved in
          WhatsApp Manager. While this is off, staff send messages themselves with the WhatsApp buttons (click-to-chat).
        </p>
        <Checkbox label="Send WhatsApp messages automatically" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <Field label="Phone number ID" hint="Meta → WhatsApp → API setup (digits, not the phone number)" error={errors.phoneNumberId}>
            <Input inputMode="numeric" value={phoneNumberId} onChange={(e) => setPhoneId(e.target.value)} placeholder="1234567890123456" />
          </Field>
          <Field label="Access token" hint={initial.hasToken ? "Saved — leave blank to keep it" : "A permanent system-user token with whatsapp_business_messaging"} error={errors.accessToken}>
            <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={initial.hasToken ? "•••••••• (saved)" : "EAAG…"} disabled={!hasKey} />
          </Field>
          <Field label="Template language" hint="As approved in Meta, e.g. en, en_US, hi, ml"><Input value={language} onChange={(e) => setLanguage(e.target.value)} /></Field>
          <Field label="Country code override" hint="Leave blank to use the business country (Settings › Business)"><Input inputMode="numeric" placeholder="From business country" value={countryCode} onChange={(e) => setCountryCode(e.target.value)} /></Field>
          <Field label="App address for links" hint={appUrl ? `Blank = ${appUrl}` : "The address customers open, e.g. https://shop.example.com"} error={errors.linkBase}>
            <Input value={linkBase} onChange={(e) => setLinkBase(e.target.value)} placeholder={appUrl || "https://"} />
          </Field>
          {initial.hasToken && <div className="flex items-end pb-2"><Checkbox label="Remove the saved token" checked={clearToken} onChange={(e) => setClearToken(e.target.checked)} /></div>}
        </div>
        {!hasKey && <p className="mt-2 text-[12.5px] text-stop">This install has no encryption key (DB_CRED_KEY), so a token can&apos;t be saved.</p>}
      </Card>

      <Card>
        <h2>Messages</h2>
        <p className="mb-2 text-[12.5px] text-ink-soft">
          Tick an event to send its template. Each template&apos;s body must have exactly these variables, in this order: {"{{1}}"}, {"{{2}}"}… as listed.
          The result (sent, or why not) shows on the job / rental timeline.
        </p>
        <div className="overflow-auto rounded-[10px] border border-line">
          <table className="dt">
            <thead><tr><th className="w-12">On</th><th>Event</th><th className="w-56">Template name</th><th>Variables</th></tr></thead>
            <tbody>
              {WA_EVENTS.map((e) => (
                <tr key={e}>
                  <td><input type="checkbox" aria-label={`Send ${WA_EVENT_LABEL[e]}`} className="h-4 w-4 accent-accent" checked={events[e].on} onChange={(x) => setEv(e, { on: x.target.checked })} /></td>
                  <td className="text-[13px]">{WA_EVENT_LABEL[e]}</td>
                  <td><Input value={events[e].template} onChange={(x) => setEv(e, { template: x.target.value })} aria-label={`Template for ${WA_EVENT_LABEL[e]}`} /></td>
                  <td className="text-[12px] text-ink-soft">{WA_EVENT_PARAMS[e].map((p, i) => `{{${i + 1}}} ${p}`).join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div><Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save"}</Button></div>

      <Card>
        <h2>Send test message</h2>
        <p className="mb-2 text-[12.5px] text-ink-soft">Uses the saved number ID and token. Meta&apos;s sample template <b>hello_world</b> (language en_US) needs no variables.</p>
        <div className="grid items-end gap-3 sm:grid-cols-4">
          <Field label="To mobile"><Input inputMode="tel" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="98xxxxxxxx" /></Field>
          <Field label="Template"><Input value={testTemplate} onChange={(e) => setTestTemplate(e.target.value)} /></Field>
          <Field label="Language"><Input value={testLang} onChange={(e) => setTestLang(e.target.value)} /></Field>
          <div className="pb-0.5"><Button type="button" variant="secondary" disabled={testing || !initial.hasToken || !testTo.trim()} onClick={test}>{testing ? "Sending…" : "Send test"}</Button></div>
        </div>
      </Card>
    </form>
  );
}
