"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Choice, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { Box, Facts, Pill } from "@/components/admin/ui";
import { fmtDateTime } from "@/lib/format";
import { adminConnectWhatsapp, adminDisconnectWhatsapp, adminSetWhatsappModule, adminTestWhatsapp, type WhatsappAdminView } from "@/lib/services/whatsapp-admin";

/**
 * Super admin › Businesses › (business) › WhatsApp — docs/31 §B8, mock-up docs/mockups/whatsapp-inbox.html (screens 3–4).
 * The module switch, the connected number, and the connect form (Quikpair or Meta direct).
 */
type Provider = "quikpair" | "meta";

const ago = (d: Date | null, tz: string) => {
  if (!d) return null;
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 24 * 60 ? `${Math.round(m / 60)} h ago` : fmtDateTime(d, tz);
};

export function WhatsappTab({ v, timeZone }: { v: WhatsappAdminView; timeZone: string }) {
  const router = useRouter();
  const { ask: confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const ch = v.channel;

  const setModule = async (on: boolean) => {
    if (!on && !(await confirm({ title: "Switch WhatsApp off?", message: "The business loses the WhatsApp menu and permissions. The number stays connected and chats are kept.", confirmLabel: "Switch off" }))) return;
    setBusy(true);
    const r = await adminSetWhatsappModule({ businessId: v.businessId, on });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(on ? "WhatsApp is on for this business" : "WhatsApp is off for this business"); router.refresh();
  };
  const disconnect = async () => {
    if (!(await confirm({ title: "Disconnect this number?", message: "Messages stop coming in and the saved keys are removed. The chats stay in the business's data.", confirmLabel: "Disconnect" }))) return;
    setBusy(true);
    const r = await adminDisconnectWhatsapp({ businessId: v.businessId });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.note ?? "Disconnected", r.data.note ? "error" : "success"); router.refresh();
  };

  if (v.offline) return <Box title="WhatsApp" pad><p className="text-[13px] text-ink-soft">This business works offline only. WhatsApp needs it online (cloud or hybrid): messages arrive on the website.</p></Box>;

  return (
    <div className="grid items-start gap-3.5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-3.5">
        <Box title={<>WhatsApp module <span className="ml-auto"><Toggle on={v.moduleOn} disabled={busy} onChange={setModule} /></span></>} pad>
          <p className="text-[13px] text-ink-soft">On: the business sees WhatsApp in its menu, and its roles can be given the WhatsApp permissions. The business can&apos;t switch it on or off itself.</p>
        </Box>
        <Box title={<>Number {ch ? <Pill tone={ch.status === "connected" ? "blue" : "redsoft"}>{ch.status === "connected" ? "Connected" : "Problem"}</Pill> : <Pill tone="grey">Not connected</Pill>}
          <span className="ml-auto flex gap-1.5">{ch ? <><Button variant="secondary" className="!h-8" onClick={() => setConnecting(true)}>Change keys</Button><Button variant="secondary" className="!h-8 !text-stop" disabled={busy} onClick={disconnect}>Disconnect</Button></>
            : <Button className="!h-8" onClick={() => setConnecting(true)}>Connect a number</Button>}</span></>} pad>
          {!ch ? <p className="text-[13px] text-ink-soft">No number yet. Connect the business&apos;s WhatsApp number through Quikpair (its API key) or straight to Meta (its own Meta app).</p> : <>
            <Facts items={[
              { label: "Provider", value: ch.providerLabel },
              { label: "Number", value: <><b>{ch.number}</b>{ch.name && <> · {ch.name}</>}</> },
              { label: "Webhook", value: ch.provider === "quikpair"
                ? (ch.webhookRegistered ? <>Registered in Quikpair <span className="font-bold text-accent">✓</span></> : <span className="text-stop">Not registered — connect again</span>)
                : (ch.lastEventAt ? <>Meta is calling in <span className="font-bold text-accent">✓</span></> : <span className="text-ink-soft">Waiting for the first event — paste the URL below into the Meta app</span>) },
              { label: "Last event", value: ago(ch.lastEventAt, timeZone) ?? "—" },
              { label: "Connected", value: fmtDateTime(ch.createdAt, timeZone) },
            ]} />
            {ch.lastError && <div className="mt-3"><Alert>{ch.lastError}</Alert></div>}
            {ch.provider === "meta" && v.hookUrl && <MetaPaste url={v.hookUrl} token={ch.verifyToken} />}
          </>}
        </Box>
      </div>
      <div className="flex min-w-0 flex-col gap-3.5">
        {v.usage && (
          <Box title="This month">
            <table className="dt"><tbody>
              <tr><td>Chats</td><td className="num">{v.usage.chats}</td></tr>
              <tr><td>Messages in</td><td className="num">{v.usage.inMonth}</td></tr>
              <tr><td>Messages out</td><td className="num">{v.usage.outMonth}</td></tr>
              <tr><td>Not delivered</td><td className={`num ${v.usage.failedMonth ? "font-semibold text-stop" : ""}`}>{v.usage.failedMonth}</td></tr>
            </tbody></table>
          </Box>
        )}
        <p className="rounded-lg bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">Templates, automatic bill and receipt messages and the bot are set here later (W2–W4).</p>
      </div>
      {confirmDialog}
      {connecting && <ConnectModal v={v} onClose={() => setConnecting(false)} onDone={() => { setConnecting(false); router.refresh(); }} />}
    </div>
  );
}

function Toggle({ on, disabled, onChange }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-5 w-[34px] rounded-full transition-colors disabled:opacity-50 ${on ? "bg-accent" : "bg-line"}`}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "right-0.5" : "left-0.5"}`} />
    </button>
  );
}

function Copy({ text }: { text: string }) {
  return <Button variant="secondary" className="!h-7 !px-2 text-[12px]" onClick={() => { void navigator.clipboard.writeText(text); toast("Copied"); }}>Copy</Button>;
}

function MetaPaste({ url, token }: { url: string; token: string | null }) {
  return (
    <div className="mt-3 rounded-lg border border-accent/40 p-3">
      <p className="mb-2 text-[13px] font-semibold">Paste into the Meta app (WhatsApp › Configuration)</p>
      <div className="grid grid-cols-[96px_1fr_auto] items-center gap-x-2 gap-y-1.5 text-[13px]">
        <span className="text-ink-soft">Callback URL</span><span className="truncate font-mono text-[12.5px]">{url}</span><Copy text={url} />
        {token && <><span className="text-ink-soft">Verify token</span><span className="font-mono text-[12.5px]">{token}</span><Copy text={token} /></>}
      </div>
      <p className="mt-2 text-[12px] text-ink-soft">Subscribe to <b>messages</b>, and to <b>smb_message_echoes</b> for a number also used in the WhatsApp Business app.</p>
    </div>
  );
}

function ConnectModal({ v, onClose, onDone }: { v: WhatsappAdminView; onClose: () => void; onDone: () => void }) {
  const saved = v.channel;
  const [provider, setProvider] = useState<Provider>(saved?.provider ?? "quikpair");
  const [f, setF] = useState({ apiKey: "", token: "", phoneNumberId: saved?.phoneNumberId ?? "", wabaId: saved?.wabaId ?? "", appSecret: "" });
  const [errs, setErrs] = useState<Record<string, string[]>>({});
  const [checked, setChecked] = useState<string | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [done, setDone] = useState<{ hookUrl: string; verifyToken: string | null } | null>(null);
  const keep = saved?.provider === provider;
  const input = { businessId: v.businessId, provider, ...f };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); setChecked(null); };

  const test = async () => {
    setBusy("test"); setErrs({});
    const r = await adminTestWhatsapp(input);
    setBusy(null);
    if (!r.ok) { setErrs(r.error.fieldErrors ?? {}); setChecked(null); toast(r.error.message, "error"); return; }
    setChecked(`${r.data.number}${r.data.name ? ` · ${r.data.name}` : ""}${r.data.quality ? ` · quality ${r.data.quality.toLowerCase()}` : ""}`);
  };
  const connect = async () => {
    setBusy("save"); setErrs({});
    const r = await adminConnectWhatsapp(input);
    setBusy(null);
    if (!r.ok) { setErrs(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(`Connected ${r.data.number}`);
    if (provider === "meta") setDone({ hookUrl: r.data.hookUrl, verifyToken: r.data.verifyToken });
    else onDone();
  };
  const blank = keep ? "Leave blank to keep the saved one" : undefined;

  return (
    <Modal title="Connect a WhatsApp number" onClose={done ? onDone : onClose} width="w-[600px]">
      {done ? (
        <div className="flex flex-col gap-3">
          <p className="text-[13.5px]">The number is connected. Now paste these into the Meta app so messages come in:</p>
          <MetaPaste url={done.hookUrl} token={done.verifyToken} />
          <div className="flex justify-end"><Button onClick={onDone}>Done</Button></div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Field label="Provider">
            <div className="flex flex-wrap gap-1.5">
              <Choice on={provider === "quikpair"} onClick={() => { setProvider("quikpair"); setChecked(null); }}>Quikpair</Choice>
              <Choice on={provider === "meta"} onClick={() => { setProvider("meta"); setChecked(null); }}>Meta (direct)</Choice>
              <Choice on={false} disabled onClick={() => {}}>MSG91 · later</Choice>
              <Choice on={false} disabled onClick={() => {}}>Infobip · later</Choice>
            </div>
          </Field>
          {provider === "quikpair" ? (
            <Field label="Quikpair API key" error={errs.apiKey} hint={blank ?? "Quikpair › WhatsApp › API & Webhooks › New API key. Tick messages, media, templates and webhooks:manage."}>
              <Input value={f.apiKey} onChange={set("apiKey")} placeholder={keep ? "qp_wa_… (saved)" : "qp_wa_…"} className="font-mono" autoComplete="off" />
            </Field>
          ) : (
            <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
              <Field label="Phone number ID" error={errs.phoneNumberId}><Input value={f.phoneNumberId} onChange={set("phoneNumberId")} className="font-mono" inputMode="numeric" /></Field>
              <Field label="WhatsApp account ID" error={errs.wabaId}><Input value={f.wabaId} onChange={set("wabaId")} className="font-mono" inputMode="numeric" /></Field>
              <div className="col-span-2"><Field label="Permanent access token" error={errs.token} hint={blank}><Input value={f.token} onChange={set("token")} className="font-mono" autoComplete="off" placeholder={keep ? "(saved)" : "EAAG…"} /></Field></div>
              <div className="col-span-2"><Field label="App secret" error={errs.appSecret} hint={blank ?? "Checks that webhook calls really come from Meta."}><Input value={f.appSecret} onChange={set("appSecret")} className="font-mono" autoComplete="off" type="password" /></Field></div>
            </div>
          )}
          {checked && <div className="rounded-lg border border-line-soft px-3 py-2 text-[13px]"><span className="mr-2 font-bold text-accent">✓</span>Number {checked}</div>}
          <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button variant="secondary" disabled={busy !== null} onClick={test}>{busy === "test" ? "Testing…" : "Test"}</Button>
            <Button disabled={busy !== null} onClick={connect}>{busy === "save" ? "Connecting…" : "Connect"}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
