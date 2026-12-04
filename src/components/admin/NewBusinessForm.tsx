"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { createBusinessAdmin } from "@/lib/services/platform";
import { DatabaseHelpPanel, TestConnectionButton } from "./DatabaseHelpPanel";
import { SHOP_TYPES, SHOP_TYPE_KEYS, shopTypeModules, type ShopType } from "@/lib/modules/shop-types";
import { MODULE_LABELS, isModuleKey } from "@/lib/modules/registry";
import { countryById, DEFAULT_COUNTRY } from "@/lib/countries";
import { CountryCodeList } from "@/components/phone/CountryCodeList";
import { EinvModeCards } from "./EinvoicingTab";
import { adminAssignEinv } from "@/lib/services/uae-einv-admin";
import { EINV_SUPPORT_LABEL, type EinvMode, type EinvSupport } from "@/lib/uae/providers";

type EinvChoices = { accounts: Array<{ id: number; label: string; provider: string; env: string }>; providers: Array<{ id: number; name: string; mofNo: number | null; support: string }> };

type Setup = "cloud" | "offline" | "shared";
const SETUPS: Array<[Setup, string, string]> = [
  ["cloud", "Its own cloud database", "A Supabase project or your own PostgreSQL. Website + desktop apps."],
  ["shared", "This server's main database", "No extra database. For trying out, a very small shop, or a one-company server."],
  ["offline", "Offline only (desktop)", "Data stays on the shop's PCs. A cloud database can be added later."],
];
const STEPS = [["business", "Business"], ["kind", "Kind of shop"], ["owner", "Owner's login"], ["plan", "Plan"], ["data", "Where the data lives"], ["einv", "E-invoicing (UAE)"]] as const;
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
export function NewBusinessForm({ plans: allPlans, note, einv }: { plans: Array<{ id: number; name: string; trialDays: number; modules: string[] | null; countryId: number | null }>; note: string; einv: EinvChoices }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [setup, setSetup] = useState<Setup>("cloud");
  const [done, setDone] = useState<Record<StepKey, boolean>>({ business: false, kind: true, owner: false, plan: true, data: false, einv: true });
  // docs/37 §12: step 6, only for a business in the UAE — where its e-invoices go, like "where the data lives"
  const [einvMode, setEinvMode] = useState<EinvMode>(einv.accounts.length ? "quikpair" : "off");
  const [password, setPassword] = useState("");
  // docs/03 §2a: the country fills currency + time zone; plans made for another country are not offered
  const [countryId, setCountryId] = useState(DEFAULT_COUNTRY.id);
  const country = countryById(countryId) ?? DEFAULT_COUNTRY;
  // the Country button while its list is open (the list sits under it)
  const [countryAt, setCountryAt] = useState<HTMLButtonElement | null>(null);
  const plans = allPlans.filter((p) => p.countryId == null || p.countryId === countryId);
  const [kind, setKind] = useState<ShopType>("general");
  const [planId, setPlanId] = useState<string>(String(plans[0]?.id ?? ""));
  // modules the kind of shop wants that the chosen plan leaves out (docs/25 §3.3: the plan is a ceiling)
  const planMods = plans.find((p) => String(p.id) === planId)?.modules ?? null;
  const wanted = Object.entries(shopTypeModules(kind)).filter(([, on]) => on).map(([k]) => k);
  const missing = planMods ? wanted.filter((k) => !planMods.includes(k)) : [];
  const soon = (SHOP_TYPES[kind].modules as readonly string[]).filter((k) => !isModuleKey(k));

  const recheck = () => {
    const f = form.current; if (!f) return;
    const v = (k: string) => String((f.elements.namedItem(k) as HTMLInputElement | null)?.value ?? "").trim();
    setDone({
      business: !!v("businessName") && !!v("shopName"),
      kind: true,
      owner: !!v("ownerName") && /\S+@\S+\.\S+/.test(v("ownerEmail")) && v("ownerPassword").length >= 8,
      plan: true,
      data: setup !== "cloud" || v("databaseUrl").length > 10,
      einv: true,
    });
  };
  useEffect(recheck, [setup, password]);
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
      shopType: kind, countryId, planId: fd.get("planId") || null, trial: fd.get("trial") === "on",
      dataSetup: setup, databaseUrl: fd.get("databaseUrl") || null, directUrl: fd.get("directUrl") || null, subdomain: fd.get("subdomain") || null,
    });
    setBusy(false);
    if (!r.ok) {
      setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error");
      const first = Object.keys(r.error.fieldErrors ?? {})[0];
      if (first) (form.current?.elements.namedItem(first) as HTMLElement | null)?.focus();
      return;
    }
    if (country.code === "AE") {
      const e = await adminAssignEinv({
        businessId: r.data.id, mode: einvMode,
        accountId: einvMode === "quikpair" ? Number(fd.get("einvAccount")) || null : null,
        own: einvMode === "own" ? { providerId: Number(fd.get("einvProvider")), env: "live", username: "", apiKeyHeader: "", participantId: "", secret: "" } : null,
        keysBy: "company", lockedByAdmin: einvMode === "quikpair", billing: (fd.get("einvBilling") as "included" | "per_bill" | "none") ?? "included",
        revenueGroup: (fd.get("einvGroup") || null) as "large" | "small" | "government" | null, registration: einvMode === "off" ? "none" : "pending_emaratax", autoSend: true, receive: false,
      });
      if (!e.ok) { toast(`Business created, but e-invoicing wasn't saved: ${e.error.message} — set it on its E-invoicing (UAE) tab`, "error"); router.push(`/admin/businesses/${r.data.id}?tab=einvoicing`); return; }
    }
    toast("Business created — the owner can sign in now"); router.push(`/admin/businesses/${r.data.id}`);
  };
  const makePassword = () => {
    const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const p = Array.from(bytes, (b) => abc[b % abc.length]).join("");
    setPassword(`${p.slice(0, 4)}-${p.slice(4, 8)}-${p.slice(8)}`);
  };

  // onSubmit, not action={save}: React resets a form after an action runs, so a refused create (a missing field, a
  // weak password) wiped what was typed and put Country back to India
  return (
    <form ref={form} onSubmit={(e) => { e.preventDefault(); void save(new FormData(e.currentTarget)); }} onInput={recheck} className="flex flex-col">
      <div className="flex gap-5">
        <nav className="sticky top-[72px] hidden h-fit w-[230px] shrink-0 flex-col gap-0.5 lg:flex">
          {STEPS.filter(([k]) => k !== "einv" || country.code === "AE").map(([k, label], i) => (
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
              <Field label="Country" required error={err.countryId} hint={`${country.currencyCode} ${country.currencySymbol} · ${country.timeZone} · mobiles +${country.dialCode}`}>
                {/* our own searchable list (the phone field's), not the browser's dropdown: picking in Chrome's list
                    didn't change the country for some owners */}
                <button type="button" data-country-id={countryId} aria-haspopup="dialog" aria-expanded={!!countryAt}
                  onClick={(e) => { const b = e.currentTarget; setCountryAt((a) => (a ? null : b)); }}
                  className="flex h-[38px] w-full items-center gap-2 rounded-lg border border-line bg-white px-3 text-left text-[14px] text-ink hover:border-[#b9c6d8] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15">
                  <span>{country.flag}</span><span className="flex-1 truncate">{country.name}</span><span className="tabular-nums text-ink-soft">+{country.dialCode}</span><span aria-hidden className="text-ink-soft">▾</span>
                </button>
                {countryAt && <CountryCodeList selected={country} home={DEFAULT_COUNTRY} anchor={countryAt}
                  onPick={(c) => { setCountryId(c.id); setPlanId(String(allPlans.find((p) => p.countryId == null || p.countryId === c.id)?.id ?? "")); countryAt.focus(); setCountryAt(null); }}
                  onClose={() => setCountryAt(null)} />}
              </Field>
              {country.code === "IN" && <>
                <Field label="State"><Input name="state" defaultValue="Kerala" /></Field>
                <Field label="GST state code" error={err.stateCode}><Input name="stateCode" defaultValue="32" inputMode="numeric" /></Field>
              </>}
            </div>
          </Section>

          <Section id="kind" n={2} title="Kind of shop">
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {SHOP_TYPE_KEYS.map((k) => {
                const mods = (SHOP_TYPES[k].modules as readonly string[]).filter(isModuleKey).map((m) => MODULE_LABELS[m]);
                return (
                  <button key={k} type="button" onClick={() => setKind(k)} aria-pressed={kind === k}
                    className={`rounded-[10px] p-3 text-left ${kind === k ? "border-2 border-brand bg-brand-soft p-[11px]" : "border border-line bg-white hover:border-accent"}`}>
                    <b className="block text-[14px]">{SHOP_TYPES[k].label}</b><span className="text-[12.5px] text-ink-soft">{SHOP_TYPES[k].desc}</span>
                    {mods.length > 0 && <span className="mt-1 block text-[12px] text-accent">{mods.join(", ")}</span>}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[12.5px] text-ink-soft">
              Only a starting point: it switches modules on{SHOP_TYPES[kind].categories.length ? ` and adds the categories ${SHOP_TYPES[kind].categories.join(", ")}` : ""}. Everything can be changed later in Settings › Business.
              {soon.length > 0 && ` ${soon.map((x) => x.replace("_", " ")).join(", ")} will switch on once ${soon.length > 1 ? "those modules are" : "that module is"} ready.`}
            </p>
            {missing.length > 0 && <p className="mt-2 rounded-lg bg-[#FBEAEA] px-3 py-2 text-[13px] text-[#C62828]">The plan picked below doesn&apos;t include {missing.map((m) => isModuleKey(m) ? MODULE_LABELS[m] : m).join(", ")} — those stay off until the plan allows them.</p>}
          </Section>

          <Section id="owner" n={3} title="Owner's login">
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

          <Section id="plan" n={4} title="Plan">
            <div className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Field label="Plan" hint="Optional — can be set later">
                <Select name="planId" value={planId} onChange={(e) => setPlanId(e.target.value)}><option value="">No plan yet</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.trialDays ? ` (${p.trialDays}-day trial)` : ""}</option>)}</Select>
              </Field>
              <div className="pb-2"><Checkbox name="trial" label="Start on the plan's free trial" defaultChecked /></div>
            </div>
          </Section>

          <Section id="data" n={5} title="Where the data lives">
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

          {country.code === "AE" && (
            <Section id="einv" n={6} title="E-invoicing (UAE)">
              <EinvModeCards mode={einvMode} onPick={setEinvMode} />
              <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {einvMode === "quikpair" && (
                  <Field label="Our account" hint={einv.accounts.length ? undefined : "Add one first in Super admin › E-invoicing › Our provider accounts"}>
                    <Select name="einvAccount">{einv.accounts.map((a) => <option key={a.id} value={a.id}>{a.label} — {a.provider} ({a.env === "live" ? "live" : "test"})</option>)}</Select>
                  </Field>
                )}
                {einvMode === "own" && (
                  <Field label="Its provider" hint="The company enters its keys in its Settings">
                    <Select name="einvProvider">{einv.providers.map((p) => <option key={p.id} value={p.id}>{p.name}{p.mofNo ? ` (#${p.mofNo})` : ""} — {EINV_SUPPORT_LABEL[p.support as EinvSupport] ?? p.support}</option>)}</Select>
                  </Field>
                )}
                <Field label="Revenue group">
                  <Select name="einvGroup" defaultValue="small"><option value="small">Below AED 50M — live 1 Jul 2027</option><option value="large">AED 50M or more — live 1 Jan 2027</option><option value="government">Government — live 1 Oct 2027</option></Select>
                </Field>
                {einvMode === "quikpair" && (
                  <Field label="Billing">
                    <Select name="einvBilling"><option value="included">Included in plan</option><option value="per_bill">Per bill over the free 100 a year</option><option value="none">Not billed</option></Select>
                  </Field>
                )}
              </div>
              <p className="mt-2 text-[12.5px] text-ink-soft">The TRN is set in the company&apos;s Settings. Remind the owner to choose the provider in EmaraTax (E-INVOICING). Everything here can be changed later on the business&apos;s E-invoicing (UAE) tab.</p>
            </Section>
          )}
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
