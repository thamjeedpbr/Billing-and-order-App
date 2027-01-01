"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Box, Pill } from "@/components/admin/ui";
import { checkGdriveWebClient, savePlatformSettings, type PlatformSettingView } from "@/lib/services/platform-settings-admin";

const ID = "gdrive.web_client_id", SECRET = "gdrive.web_client_secret";
const link = "font-medium text-accent hover:underline";

/** docs/31 §A4 — the Google client for the website's own backups to a company's Google Drive: steps, two values, a check. */
export function GdriveWebSetup({ rows, redirectUri }: { rows: PlatformSettingView[]; redirectUri: string }) {
  const router = useRouter();
  const id = rows.find((r) => r.key === ID), secret = rows.find((r) => r.key === SECRET);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = !!id && id.source !== "none" && !!secret && secret.source !== "none";
  const dirty = Object.keys(vals).length > 0;
  const type = (k: string, v: string) => { setVals((x) => ({ ...x, [k]: v })); setResult(null); };
  const check = async () => {
    setBusy("check");
    const r = await checkGdriveWebClient({});
    setBusy(null);
    setResult(r.ok ? { ok: true, text: "Google knows this client. Companies can connect their Google Drive now." } : { ok: false, text: r.error.message });
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty) return;
    if (ready && vals[ID] !== undefined && vals[ID].trim() !== (id.value ?? "") && !confirm("Change the client ID? Every company already connected must sign in to Google Drive again.")) return;
    setBusy("save"); setErrors({}); setResult(null);
    const r = await savePlatformSettings({ values: vals });
    setBusy(null);
    if (!r.ok) {
      setErrors(Object.fromEntries(Object.entries(r.error.fieldErrors ?? {}).map(([k, v]) => [k.replace(/^values\./, ""), v ?? []])));
      toast(r.error.message, "error");
      return;
    }
    toast("Saved"); setVals({}); router.refresh();
  };
  return (
    <div className="grid items-start gap-3.5 lg:grid-cols-[1fr_420px]">
      <Box title="Website companies: make the client (once)" pad>
        <ol className="ml-5 flex list-decimal flex-col gap-2 text-[13.5px] leading-relaxed">
          <li>In the <a className={link} href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener noreferrer">Google Cloud project ↗</a> used for backups, turn on the Google Drive API and publish the app (Audience › External), with the scope <code>…/auth/drive.file</code>.</li>
          <li>Under <b>Clients</b> press <b>Create client</b> and choose the type <b>Web application</b>.</li>
          <li>Under <b>Authorized redirect URIs</b> add exactly <code className="break-all rounded bg-zebra px-1 font-mono text-[12.5px]">{redirectUri}</code></li>
          <li>Copy the client ID and secret into the boxes here, press Save, then <b>Check with Google</b>.</li>
        </ol>
        <p className="mt-3 text-[13px] text-ink-soft">After that a company connects under its Storage &amp; backup tab (+ Second copy › Google Drive), or itself in Settings › Backups.</p>
      </Box>
      <form onSubmit={save}>
        <Box title="Website client" pad>
          <div className="flex flex-col gap-2.5">
            <div><Pill tone={ready ? "blue" : "redsoft"}>{ready ? "Saved" : "Not set up"}</Pill></div>
            <Field label="Client ID" error={errors[ID]}>
              <Input value={vals[ID] ?? id?.value ?? ""} onChange={(e) => type(ID, e.target.value)} placeholder={id?.placeholder} autoComplete="off" spellCheck={false} className="font-mono" />
            </Field>
            <Field label="Client secret" error={errors[SECRET]}>
              <Input type="password" value={vals[SECRET] ?? ""} onChange={(e) => type(SECRET, e.target.value)} autoComplete="off" spellCheck={false} className="font-mono"
                placeholder={secret?.source === "none" ? secret.placeholder : `••••••••${secret?.tail ? ` ${secret.tail}` : ""} — type to replace`} />
            </Field>
            {result && <p role="status" className={`rounded-md px-3 py-2 text-[13px] ${result.ok ? "bg-accent/10 text-accent" : "bg-stop/10 text-stop"}`}>{result.ok ? "✓ " : ""}{result.text}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={!ready || dirty || !!busy} onClick={() => void check()}>{busy === "check" ? "Checking…" : "Check with Google"}</Button>
              <Button type="submit" disabled={!dirty || !!busy}>{busy === "save" ? "Saving…" : "Save"}</Button>
            </div>
          </div>
        </Box>
      </form>
    </div>
  );
}
