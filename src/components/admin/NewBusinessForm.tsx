"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { createBusinessAdmin } from "@/lib/services/platform";
import { DatabaseHelpPanel, TestConnectionButton } from "./DatabaseHelpPanel";

type Setup = "cloud" | "offline" | "shared";
const SETUPS: Array<[Setup, string, string]> = [
  ["cloud", "Its own cloud database", "A Supabase project or your own PostgreSQL. Website + desktop apps."],
  ["shared", "This server's main database", "No extra database. For trying out, a very small shop, or a one-company server."],
  ["offline", "Offline only (desktop)", "Data stays on the shop's PCs. A cloud database can be added later."],
];
const STEPS = [["business", "Business"], ["owner", "Owner's login"], ["plan", "Plan"], ["data", "Where the data lives"]] as const;
type StepKey = (typeof STEPS)[number][0];

function Section({ id, n, title, children }: { id: StepKey; n: number; title: string; children: ReactNode }) {
  return (
    <section id={`step-${id}`} className="scroll-mt-[64px] rounded-[10px] border border-line bg-white p-4">
      <h2 className="mb-3 text-[15px] font-semibold">{n} · {title}</h2>
      {children}
    </section>
  );
}

/** Super admin › New business: business + first shop + owner login + plan + where its data lives (docs/20 §3). */
export function NewBusinessForm({ plans, note }: { plans: Array<{ id: number; name: string; trialDays: number }>; note: string }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [setup, setSetup] = useState<Setup>("cloud");
  const [done, setDone] = useState<Record<StepKey, boolean>>({ business: false, owner: false, plan: true, data: false });
  const [password, setPassword] = useState("");

  const recheck = () => {
    const f = form.current; if (!f) return;
    const v = (k: string) => String((f.elements.namedItem(k) as HTMLInputElement | null)?.value ?? "").trim();
    setDone({
      business: !!v("businessName") && !!v("shopName"),
      owner: !!v("ownerName") && /\S+@\S+\.\S+/.test(v("ownerEmail")) && v("ownerPassword").length >= 8,
      plan: true,
      data: setup !== "cloud" || v("databaseUrl").length > 10,
    });
  };
  useEffect(recheck, [setup, password]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); form.current?.requestSubmit(); }
      else if (e.key === "Escape" && !document.querySelector("aside, [role=dialog]")) router.push("/admin/businesses");
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [router]);

  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const r = await createBusinessAdmin({
      businessName: fd.get("businessName"), shopName: fd.get("shopName"), state: fd.get("state") || undefined, stateCode: fd.get("stateCode") || undefined,
      ownerName: fd.get("ownerName"), ownerEmail: fd.get("ownerEmail"), ownerPassword: fd.get("ownerPassword"),
      planId: fd.get("planId") || null, trial: fd.get("trial") === "on",
      dataSetup: setup, databaseUrl: fd.get("databaseUrl") || null, directUrl: fd.get("directUrl") || null, subdomain: fd.get("subdomain") || null,
    });
    setBusy(false);
    if (!r.ok) {
      setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error");
      const first = Object.keys(r.error.fieldErrors ?? {})[0];
      if (first) (form.current?.elements.namedItem(first) as HTMLElement | null)?.focus();
      return;
    }
    toast("Business created — the owner can sign in now"); router.push(`/admin/businesses/${r.data.id}`);
  };
  const makePassword = () => {
    const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const p = Array.from(bytes, (b) => abc[b % abc.length]).join("");
    setPassword(`${p.slice(0, 4)}-${p.slice(4, 8)}-${p.slice(8)}`);
  };

  return (
    <form ref={form} action={save} onInput={recheck} className="flex flex-col">
      <div className="flex gap-5">
        <nav className="sticky top-[72px] hidden h-fit w-[230px] shrink-0 flex-col gap-0.5 lg:flex">
          {STEPS.map(([k, label], i) => (
            <a key={k} href={`#step-${k}`} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[14px] text-ink-soft hover:bg-white">
              <span className={`grid h-[22px] w-[22px] place-items-center rounded-full text-[12px] font-semibold ${done[k] ? "bg-accent text-white" : "border-[1.5px] border-line"}`}>{done[k] ? "✓" : i + 1}</span>{label}
            </a>
          ))}
          <p className="mt-3 px-2.5 text-[12.5px] text-ink-soft">Creates the business, its first shop and the owner&apos;s login. {note}</p>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <Section id="business" n={1} title="Business">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Field label="Business name" required error={err.businessName}><Input name="businessName" required autoFocus /></Field>
              <Field label="First shop" required error={err.shopName}><Input name="shopName" required placeholder="e.g. Main counter" /></Field>
              <Field label="State"><Input name="state" defaultValue="Kerala" /></Field>
              <Field label="GST state code" error={err.stateCode}><Input name="stateCode" defaultValue="32" inputMode="numeric" /></Field>
            </div>
          </Section>

          <Section id="owner" n={2} title="Owner's login">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Field label="Owner's name" required error={err.ownerName}><Input name="ownerName" required /></Field>
              <Field label="Owner's email (sign-in)" required error={err.ownerEmail}><Input name="ownerEmail" type="email" required autoComplete="off" /></Field>
              <Field label="Owner's password" required hint="At least 8 characters. Share it with the owner" error={err.ownerPassword}>
                <div className="flex gap-1.5">
                  <Input name="ownerPassword" type="text" required minLength={8} className="font-mono" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  <Button type="button" variant="secondary" onClick={makePassword}>Make one</Button>
                </div>
              </Field>
            </div>
          </Section>

          <Section id="plan" n={3} title="Plan">
            <div className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Field label="Plan" hint="Optional — can be set later">
                <Select name="planId" defaultValue={plans[0]?.id ?? ""}><option value="">No plan yet</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.trialDays ? ` (${p.trialDays}-day trial)` : ""}</option>)}</Select>
              </Field>
              <div className="pb-2"><Checkbox name="trial" label="Start on the plan's free trial" defaultChecked /></div>
            </div>
          </Section>

          <Section id="data" n={4} title="Where the data lives">
            <div className="grid gap-2.5 md:grid-cols-3">
              {SETUPS.map(([k, title, body]) => (
                <button key={k} type="button" onClick={() => setSetup(k)} aria-pressed={setup === k}
                  className={`rounded-[10px] p-3 text-left ${setup === k ? "border-2 border-brand bg-brand-soft p-[11px]" : "border border-line bg-white hover:border-accent"}`}>
                  <b className="block text-[14px]">{title}</b><span className="text-[12.5px] text-ink-soft">{body}</span>
                </button>
              ))}
            </div>
            {setup === "cloud" && (
              <div className="mt-3 flex flex-col gap-3">
                <div className="flex items-center gap-3"><span className="text-[13px] text-ink-soft">An empty database, made for this business.</span><DatabaseHelpPanel /></div>
                <Field label="PostgreSQL address" required hint="Checked before anything is created, then stored encrypted" error={err.databaseUrl}>
                  <div className="flex gap-1.5"><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} placeholder="postgres://user:password@host:6543/postgres" /><TestConnectionButton /></div>
                </Field>
                <Field label="Direct address (optional)" hint="Supabase: the Session pooler, port 5432. Your own server: leave empty" error={err.directUrl}><Input name="directUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field>
              </div>
            )}
            <div className="mt-3 max-w-[360px]">
              <Field label="Subdomain (optional)" hint="The business's own sign-in address" error={err.subdomain}>
                <div className="flex items-center gap-1.5"><Input name="subdomain" placeholder="e.g. rahmanstores" autoCapitalize="none" /><span className="shrink-0 text-[13px] text-ink-soft">.quikpair.com</span></div>
              </Field>
            </div>
          </Section>
        </div>
      </div>

      <div className="sticky bottom-0 z-20 -mx-3 mt-4 flex items-center gap-2.5 border-t border-line bg-white px-5 py-3 sm:-mx-5">
        <span className="hidden text-[13.5px] text-ink-soft md:block">{setup === "cloud" ? "The database is checked first. If anything fails, nothing is left half-made." : "If anything fails, nothing is left half-made."}</span>
        <div className="ml-auto flex gap-2">
          <Link href="/admin/businesses" className="inline-flex h-[38px] items-center gap-2 rounded-lg border border-line bg-white px-3.5 text-[14px] font-semibold hover:bg-zebra">Cancel <span className="kbd text-ink-soft">Esc</span></Link>
          <Button type="submit" disabled={busy} hotkey="Ctrl S">{busy ? (setup === "cloud" ? "Checking and setting up…" : "Creating…") : "Create business"}</Button>
        </div>
      </div>
    </form>
  );
}
