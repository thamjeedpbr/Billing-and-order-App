"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button } from "@/components/ui";
import { desktop } from "@/lib/desktop";
import { fmtBytes } from "@/lib/format-bytes";
import { fmtDateTime } from "@/lib/format";
import type { RestoreShop } from "@/lib/services/pc-restore";
import { fetchRestoreGoogle, restoreGoogleShops, restoreGoogleState, startRestoreGoogle } from "./actions";

const OLD_APP = "Update the desktop app to do this from here (or use the app menu: This PC › Restore from backup…)";

export function RestoreOnNewPc({ gdrive }: { gdrive: boolean }) {
  const [step, setStep] = useState<"choose" | "waiting" | "pick">("choose");
  const [email, setEmail] = useState("");
  const [shops, setShops] = useState<RestoreShop[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // while the browser is at Google: ask every 2 s how it went
  useEffect(() => {
    if (step !== "waiting") return;
    let on = true;
    const t = setInterval(async () => {
      const r = await restoreGoogleState();
      if (!on || (r.ok && r.data.state === "waiting")) return;
      on = false; clearInterval(t);
      if (!r.ok || r.data.state !== "done") { setError(r.ok ? (r.data.state === "error" ? r.data.error : "Sign in again") : r.error); setStep("choose"); return; }
      setEmail(r.data.email); setStep("pick");
      const l = await restoreGoogleShops();
      if (l.ok) setShops(l.data); else { setError(l.error); setStep("choose"); }
    }, 2000);
    return () => { on = false; clearInterval(t); };
  }, [step]);

  const signIn = async () => {
    setBusy("google"); setError(null); setShops(null);
    const r = await startRestoreGoogle();
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    setStep("waiting");
    window.open(r.data.url, "_blank", "noopener"); // the desktop app opens it in the PC's own browser
  };
  const fromFile = () => { const b = desktop()?.backup; if (b) void b.restore(); else setError(OLD_APP); };
  const restore = async (id: string) => {
    const b = desktop()?.backup;
    if (!b?.restoreFile) { setError(OLD_APP); return; }
    setBusy(id); setError(null);
    const r = await fetchRestoreGoogle(id);
    if (!r.ok) setError(r.error);
    else if (!(await b.restoreFile(r.data.file))) setError("The app couldn't start the restore — try again");
    setBusy(null);
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-app p-6">
      <div className="flex w-full max-w-[560px] flex-col gap-3 rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">Restore a backup</h1>
          <p className="text-[13px] text-ink-soft">Everything in the backup comes to this PC: bills, stock, customers and users. Afterwards, sign in as you did on the old PC.</p>
        </div>
        {error && <p role="alert" className="rounded-md bg-stop/10 px-3 py-2 text-[13px] text-stop">{error}</p>}
        {step === "pick" ? (<>
          <p className="text-[13px]">Google Drive of <b>{email}</b></p>
          {!shops ? <p className="text-[13px] text-ink-soft">Looking for backups…</p>
            : !shops.length ? <p className="rounded-md bg-app px-3 py-2 text-[13px]">No Quikpair backups in this Google Drive. Was it another Google account?</p>
            : shops.map((s) => (
              <section key={s.id}>
                <h2 className="mb-1 font-semibold">{s.name}</h2>
                <ul className="max-h-[300px] overflow-y-auto rounded-md border border-line">
                  {s.files.map((f, i) => (
                    <li key={f.id} className="flex items-center gap-3 border-b border-line px-3 py-2 text-[13px] last:border-b-0">
                      <span className="min-w-0 flex-1">{f.at ? fmtDateTime(f.at, Intl.DateTimeFormat().resolvedOptions().timeZone) : f.name} <span className="text-ink-soft">· {fmtBytes(f.bytes)}{f.locked && " · 🔒 locked"}</span> {i === 0 && <Badge tone="blue">Newest</Badge>}</span>
                      <Button type="button" variant={i === 0 ? undefined : "secondary"} disabled={!!busy} onClick={() => void restore(f.id)}>{busy === f.id ? "Getting it…" : "Restore"}</Button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          <div><Button type="button" variant="secondary" disabled={!!busy} onClick={() => void signIn()}>Use another Google account</Button></div>
        </>) : (<>
          <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-3">
            <span className="min-w-0 flex-1"><b className="block">From Google Drive</b><span className="text-[12.5px] text-ink-soft">{step === "waiting" ? "Finish in the browser window that opened, then come back here." : gdrive ? "Sign in with the Google account the old PC copied to." : "Not ready on this PC yet. Use the app menu Company › Sync company details, then open this page again."}</span></span>
            <Button type="button" disabled={!gdrive || !!busy} onClick={() => void signIn()}>{step === "waiting" ? "Open it again" : "Sign in with Google"}</Button>
          </div>
          <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-3">
            <span className="min-w-0 flex-1"><b className="block">From a file</b><span className="text-[12.5px] text-ink-soft">On a USB drive, a network folder, or downloaded from your cloud storage.</span></span>
            <Button type="button" variant="secondary" onClick={fromFile}>Choose the file…</Button>
          </div>
        </>)}
        <Link href="/setup" className="text-[13px] text-accent hover:underline">← Start a new shop instead</Link>
      </div>
    </main>
  );
}
