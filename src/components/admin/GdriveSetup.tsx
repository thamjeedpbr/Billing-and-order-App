"use client";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box, Pill } from "@/components/admin/ui";
import { checkGdriveClient, savePlatformSettings, type PlatformSettingView } from "@/lib/services/platform-settings-admin";

const ID = "gdrive.client_id", SECRET = "gdrive.client_secret";
const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-accent hover:underline">{children} ↗</a>;
const Steps = ({ children }: { children: ReactNode }) => <ol className="ml-5 flex list-decimal flex-col gap-2 text-[13.5px] leading-relaxed">{children}</ol>;
const Code = ({ children }: { children: ReactNode }) => <code className="break-words rounded bg-zebra px-1 py-px font-mono text-[12.5px]">{children}</code>;

/** docs/38 §14 — the Google client for shop PCs' backups: the two values, a check with Google, and both sets of steps. */
export function GdriveSetup({ rows, site }: { rows: PlatformSettingView[]; site: string }) {
  const router = useRouter();
  const id = rows.find((r) => r.key === ID), secret = rows.find((r) => r.key === SECRET);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = !!id && id.source !== "none" && !!secret && secret.source !== "none";
  const dirty = Object.keys(vals).length > 0;
  const changesId = ready && vals[ID] !== undefined && vals[ID].trim() !== (id.value ?? "");
  const type = (k: string, v: string) => { setVals((x) => ({ ...x, [k]: v })); setResult(null); };

  const check = async () => {
    setBusy("check");
    const r = await checkGdriveClient({});
    setBusy(null);
    setResult(r.ok ? { ok: true, text: "Google knows this client. Shops can connect once their PC has checked in." } : { ok: false, text: r.error.message });
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty) return;
    if (changesId && !confirm("Change the client ID? Every shop already connected must sign in to Google Drive again.")) return;
    setBusy("save"); setErrors({}); setResult(null);
    const r = await savePlatformSettings({ values: vals });
    setBusy(null);
    if (!r.ok) {
      setErrors(Object.fromEntries(Object.entries(r.error.fieldErrors ?? {}).map(([k, v]) => [k.replace(/^values\./, ""), v ?? []])));
      toast(r.error.message, "error");
      return;
    }
    const both = (vals[ID] ?? id?.value ?? "").trim() && (vals[SECRET] === undefined ? secret?.source !== "none" : vals[SECRET].trim());
    toast("Saved"); setVals({}); router.refresh();
    if (both) await check();
  };

  return (
    <div className="grid items-start gap-3.5 lg:grid-cols-[1fr_420px]">
      <div className="flex min-w-0 flex-col gap-3.5">
        <Box title="1. Make the Google client (once, about 15 minutes)" pad>
          <Steps>
            <li>Open <Out href="https://console.cloud.google.com/projectcreate">Google Cloud › New project</Out> with the company&apos;s Google account. Name it <Code>Quikpair backups</Code>. Keep it apart from the YouTube project, so one can&apos;t disturb the other.</li>
            <li>Turn on the <Out href="https://console.cloud.google.com/apis/library/drive.googleapis.com">Google Drive API</Out> for that project: press <b>Enable</b>.</li>
            <li>Open <Out href="https://console.cloud.google.com/auth/branding">Google Auth Platform › Branding</Out> and fill in:
              <ul className="ml-5 mt-1 list-disc">
                <li>App name <Code>Quikpair</Code> and your support email. Shops see both on Google&apos;s page.</li>
                <li>Home page <Code>{site}</Code> and privacy policy <Code>{site}/privacy</Code>.</li>
              </ul>
            </li>
            <li>Under <Out href="https://console.cloud.google.com/auth/audience">Audience</Out> choose <b>External</b>, then press <b>Publish app</b>. Don&apos;t leave it on <b>Testing</b>: only listed test users could sign in, and their sign-in would stop after 7 days.</li>
            <li>Under <Out href="https://console.cloud.google.com/auth/scopes">Data access</Out> add only <Code>https://www.googleapis.com/auth/drive.file</Code>. It lets the app see only the files it makes.</li>
            <li>Under <Out href="https://console.cloud.google.com/auth/clients">Clients</Out> press <b>Create client</b> and choose the type <b>Desktop app</b>. Copy the client ID and the client secret into the box on this page straight away: Google may show the secret only once.</li>
            <li>If Google offers to <b>verify your branding</b>, submit it. Verified, the Quikpair name and logo show on the sign-in page.</li>
          </Steps>
        </Box>
        <Box title="2. What each shop does" pad>
          <Steps>
            <li>On the shop PC, open <b>Settings › Backups</b> and press <b>Add a place</b>.</li>
            <li>Choose <b>Google Drive</b>, then press <b>Sign in with Google</b>.</li>
            <li>In the browser, choose the Google account and press <b>Continue</b> or <b>Allow</b>.</li>
            <li>Go back to Quikpair and press <b>Save</b>. The newest backup is copied straight away, then one after every backup.</li>
          </Steps>
          <p className="mt-3 text-[13px] text-ink-soft">This is for PCs that keep the shop&apos;s data themselves. Companies that only use the website, and PCs that work on a company&apos;s own cloud database, don&apos;t need it.</p>
        </Box>
        <Box title="If it doesn't work" pad>
          <ul className="ml-5 flex list-disc flex-col gap-2 text-[13.5px] leading-relaxed">
            <li><b>Google Drive is grey on the shop PC.</b> The PC hasn&apos;t got the client yet. It asks every hour; on the PC, <b>Company › Sync company details</b> asks at once. Still grey: update the desktop app, then try again.</li>
            <li><b>&ldquo;Access blocked&rdquo; on Google&apos;s page.</b> The app is still on Testing. Do step 4 above.</li>
            <li><b>&ldquo;Google Drive API has not been used&rdquo;.</b> Do step 2 above, wait a few minutes, then sign in again.</li>
            <li><b>The shop changed to a new PC.</b> Activate the new PC, then on its first screen press <b>Restore a backup</b> and choose Google Drive.</li>
          </ul>
        </Box>
      </div>

      <form onSubmit={save} data-hotkey-form className="lg:sticky lg:top-[64px]">
        <Box title="Google client" pad>
          <div className="flex flex-col gap-2.5">
            <div><Pill tone={ready ? "blue" : "redsoft"}>{ready ? "Saved" : "Not set up"}</Pill>
              <p className="mt-1.5 text-[13px] text-ink-soft">{ready ? "Shop PCs get it by themselves within an hour. No new desktop release is needed." : "Until both boxes are filled in, shops see Google Drive in grey."}</p></div>
            <Field label="Client ID" error={errors[ID]}>
              <Input value={vals[ID] ?? id?.value ?? ""} onChange={(e) => type(ID, e.target.value)} placeholder={id?.placeholder} autoComplete="off" spellCheck={false} className="font-mono" />
            </Field>
            <Field label="Client secret" error={errors[SECRET]}>
              <Input type="password" value={vals[SECRET] ?? ""} onChange={(e) => type(SECRET, e.target.value)} autoComplete="off" spellCheck={false} className="font-mono"
                placeholder={secret?.source === "none" ? secret.placeholder : `••••••••${secret?.tail ? ` ${secret.tail}` : ""} — type to replace`} />
            </Field>
            {changesId && <p className="text-[12.5px] text-stop">With a new client ID, every shop already connected must sign in to Google Drive again.</p>}
            {result && <p role="status" className={`rounded-md px-3 py-2 text-[13px] ${result.ok ? "bg-accent/10 text-accent" : "bg-stop/10 text-stop"}`}>{result.ok ? "✓ " : ""}{result.text}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={!ready || dirty || !!busy} title={dirty ? "Save first" : undefined} onClick={() => void check()}>{busy === "check" ? "Checking…" : "Check with Google"}</Button>
              <Button type="submit" disabled={!dirty || !!busy} hotkey="Ctrl+S" data-hotkey="save">{busy === "save" ? "Saving…" : "Save"}</Button>
            </div>
          </div>
        </Box>
      </form>
    </div>
  );
}
