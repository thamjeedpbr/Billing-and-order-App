"use client";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "@/components/ui/toast";
import { testDatabaseAddress } from "@/lib/services/platform";

const GUIDE_HREF = "/admin/guide/database";
const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-zebra px-1 py-px font-mono text-[12px]">{children}</code>;
const Pre = ({ children }: { children: string }) => <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-zebra px-2.5 py-2 font-mono text-[11.5px] leading-relaxed">{children}</pre>;
function Step({ n, children }: { n: number; children: ReactNode }) {
  return <li className="flex gap-2.5"><span className="mt-px grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-brand text-[12px] font-bold text-white">{n}</span><div className="min-w-0">{children}</div></li>;
}

const TABS = { supabase: "Supabase", own: "Own server", here: "This server" } as const;

/**
 * "Where do I get this address?" next to every database address field (New business, Move, Change address): opens the
 * short guide beside the form — Supabase, own server or this server — with a link to the full guide (/admin/guide/database).
 */
export function DatabaseHelpPanel({ pooler = true }: { pooler?: boolean }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<keyof typeof TABS>("supabase");
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [open]);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="text-[13px] font-semibold text-accent hover:underline">Where do I get this address?</button>
      {open && (
        <aside className="fixed inset-y-0 right-0 z-[120] flex w-full max-w-[470px] flex-col border-l border-line bg-white shadow-[-18px_0_40px_rgba(11,61,145,.14)] sm:top-[52px]">
          <header className="flex items-center border-b border-line-soft px-4 py-3"><b className="text-[16px]">Where do I get this address?</b><button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded px-2 text-[18px] text-ink-soft hover:bg-zebra">✕</button></header>
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-3.5 text-[13.5px] leading-relaxed">
            <div className="flex self-start overflow-hidden rounded-lg border border-line">
              {(Object.keys(TABS) as Array<keyof typeof TABS>).map((k) => <button key={k} type="button" onClick={() => setTab(k)} className={`h-[34px] border-r border-line-soft px-3 text-[13.5px] last:border-r-0 ${tab === k ? "bg-brand-soft font-semibold text-brand" : "text-ink-soft hover:bg-zebra"}`}>{TABS[k]}</button>)}
            </div>
            {tab === "supabase" && <>
              <ol className="flex flex-col gap-2.5">
                <Step n={1}>At <b>supabase.com</b>, create a <b>New project</b> named after the business. Region: <b>South Asia (Mumbai)</b>.</Step>
                <Step n={2}>Press <b>Generate a password</b> and <b>save it now</b>. It is part of the address.</Step>
                <Step n={3}>When the project is ready, press <b>Connect</b> at the top of its page and choose <b>URI</b>.</Step>
                <Step n={4}><b>Transaction pooler</b> (port 6543) goes in <i>PostgreSQL address</i>:<Pre>{"postgres://postgres.<project id>:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:6543/postgres"}</Pre></Step>
                {pooler && <Step n={5}><b>Session pooler</b> (port 5432) goes in <i>Direct address</i>. Skip &ldquo;Direct connection&rdquo;: it needs IPv6.</Step>}
                <Step n={pooler ? 6 : 5}>Replace <Code>[YOUR-PASSWORD]</Code> with the password. Write <Code>@ # / ?</Code> as <Code>%40 %23 %2F %3F</Code>.</Step>
              </ol>
              <p className="rounded-lg bg-brand-soft px-3 py-2.5 text-[13px] text-accent-2">Leave the project empty: the app creates every table. A paying business is best on Supabase <b>Pro</b>, which has daily backups.</p>
            </>}
            {tab === "own" && <>
              <p>One PostgreSQL 15+ server can hold many businesses, each with <b>its own database and login</b>. On the database server:</p>
              <Pre>{`NAME=rahman_stores
PASS=$(openssl rand -hex 24); echo "$PASS"
sudo -u postgres psql -c "create role $NAME login password '$PASS';"
sudo -u postgres psql -c "create database $NAME owner $NAME;"
echo "hostssl $NAME $NAME 46.202.164.131/32 scram-sha-256" \\
  >> /etc/postgresql/16/main/pg_hba.conf
systemctl reload postgresql`}</Pre>
              <p><i>PostgreSQL address</i>:</p>
              <Pre>{"postgres://rahman_stores:<password>@db.yourcompany.com:5432/rahman_stores"}</Pre>
              <p>Leave <i>Direct address</i> empty. The server must listen on the network, allow this app server&apos;s IP in its firewall, and have TLS on (Ubuntu&apos;s default). The full guide has the one-time server set-up.</p>
            </>}
            {tab === "here" && <>
              <p>PostgreSQL on this same VPS needs no TLS:</p>
              <Pre>{"postgres://rahman_stores:<password>@127.0.0.1:5432/rahman_stores"}</Pre>
              <p className="rounded-lg bg-stop-soft px-3 py-2.5 text-[13px] text-stop">Not recommended: this server is shared with the Quikpair backend (2 cores), and one disk failure would lose both. Prefer Supabase or a separate database server.</p>
            </>}
            <a href={GUIDE_HREF} target="_blank" rel="noreferrer" className="text-[13.5px] font-semibold text-accent hover:underline">Open the full guide: errors, server set-up, backups</a>
          </div>
        </aside>
      )}
    </>
  );
}

/** "Test the connection only": runs the same checks as Create / Move on the form's databaseUrl field, changes nothing. */
export function TestConnectionButton({ businessId = null, existing = false }: { businessId?: number | null; existing?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" disabled={busy} className="h-[38px] rounded-lg px-3 text-[14px] font-semibold text-accent hover:bg-sel disabled:opacity-50"
      onClick={async (e) => {
        const url = (e.currentTarget.form?.elements.namedItem("databaseUrl") as HTMLInputElement | null)?.value ?? "";
        if (!url.trim()) { toast("Paste the PostgreSQL address first", "error"); return; }
        setBusy(true);
        const r = await testDatabaseAddress({ databaseUrl: url, businessId, existing });
        setBusy(false);
        if (r.ok) toast(`Connected to ${r.data.host} — PostgreSQL ${r.data.version.split(" ")[0]}${existing ? ", this business's data" : r.data.fresh ? ", empty" : ", already ours"}`);
        else toast(r.error.message, "error");
      }}>{busy ? "Testing…" : "Test the connection only"}</button>
  );
}
