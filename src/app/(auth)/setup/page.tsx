import { notFound, redirect } from "next/navigation";
import { isDesktop } from "@/lib/runtime";
import { Alert, Button, Field, Input, LinkButton, Select } from "@/components/ui";
import { activeCountries, countryByCode, countryLabel, DEFAULT_COUNTRY } from "@/lib/countries";
import { taxWords } from "@/lib/tax-system";
import { showPhone } from "@/lib/phone-core";
import { fmtDateShort } from "@/lib/format";

// per request: the desktop app checks its own database for first-run setup before anything else
export const dynamic = "force-dynamic";

/**
 * docs/18 §0 "Changing setup": a PC activated for a business that lives on the website never starts a business of its
 * own — that would be a separate copy the website never sees. It downloads the website's business instead, which needs
 * cloud sync (B or C) allowed for the company. Old licences don't say, and keep the old behaviour.
 */
async function cloudBusiness() {
  const p = await (await import("@/lib/desktop/licence-state")).desktopLicencePayload();
  if (!p?.cloud) return null;
  return { business: p.business, sync: p.setups.some((x) => x === "hub_sync" || x === "per_pc") };
}

/** docs/39 §12.6 (V2): an offline company registered in Super admin — its details come in the licence. */
async function registeredCompany() {
  const p = await (await import("@/lib/desktop/licence-state")).desktopLicencePayload();
  return p && !p.cloud && p.company ? { company: p.company, plan: p.plan, paidUntil: p.paidUntil ?? null } : null;
}

/** "Confirm and start": the business from Quikpair's details; the owner picks only their sign-in on this PC. */
async function confirmAndStart(formData: FormData) {
  "use server";
  if (!isDesktop()) notFound();
  const r = await registeredCompany();
  if (!r) redirect("/setup");
  const c = r.company;
  const { createBusinessOnPc } = await import("@/lib/desktop/setup");
  const { z } = await import("zod");
  const parsed = z.object({
    username: z.string().trim().toLowerCase().min(2, "At least 2 characters").regex(/^[a-z0-9._-]+$/, "Letters, numbers, . _ - only"),
    password: z.string().min(8, "At least 8 characters"),
    pin: z.string().regex(/^\d{4,8}$/, "4 to 8 digits"),
  }).safeParse(Object.fromEntries(["username", "password", "pin"].map((k) => [k, String(formData.get(k) ?? "")])));
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    redirect(`/setup?error=${encodeURIComponent(`${String(i.path[0] ?? "")}: ${i.message}`)}`);
  }
  if (parsed.data.password !== String(formData.get("password2") ?? "")) redirect(`/setup?error=${encodeURIComponent("The two passwords don't match")}`);
  const country = countryByCode(c.country) ?? DEFAULT_COUNTRY;
  try {
    await createBusinessOnPc({ ...parsed.data, businessName: c.name, shopName: c.shopName, countryId: country.id, state: c.state, stateCode: c.stateCode,
      taxNumber: c.taxNumber, shopType: c.shopType, address: c.address, phone: c.phone, firstName: c.ownerName, email: c.ownerEmail, registeredV: c.v });
  } catch (e) { console.error(e); redirect(`/setup?error=${encodeURIComponent("Could not set up — is this PC already set up?")}`); }
  redirect("/");
}

/** Desktop app, first run: create the business on this PC (docs/18 §0 setup A). Not reachable on the hosted app. */
async function setUp(formData: FormData) {
  "use server";
  if (!isDesktop()) notFound();
  if (await cloudBusiness()) redirect("/setup");
  if (await registeredCompany()) redirect("/setup");
  const { createLocalBusiness, setupSchema } = await import("@/lib/desktop/setup");
  const raw = Object.fromEntries(["businessName", "shopName", "countryId", "state", "stateCode", "gstin", "firstName", "email", "username", "password", "pin"].map((k) => [k, String(formData.get(k) ?? "").trim() || undefined]));
  const parsed = setupSchema.safeParse({ ...raw, gstin: raw.gstin ?? null });
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    redirect(`/setup?error=${encodeURIComponent(`${String(i.path[0] ?? "")}: ${i.message}`)}`);
  }
  if (parsed.data.password !== String(formData.get("password2") ?? "")) redirect(`/setup?error=${encodeURIComponent("The two passwords don't match")}`);
  try { await createLocalBusiness(parsed.data); }
  catch (e) { console.error(e); redirect(`/setup?error=${encodeURIComponent("Could not set up — is this PC already set up?")}`); }
  redirect("/");
}

/** A replaced PC: its data comes back from a backup instead of starting empty (docs/38 §14). */
function RestoreLink() {
  return (
    <div className="mb-4 flex items-center gap-3 rounded-lg border border-line bg-zebra px-3 py-2.5 text-[13px]">
      <span className="min-w-0 flex-1"><b className="block">Moving from another PC?</b><span className="text-ink-soft">Bring the shop back from a backup. Nothing to fill in below.</span></span>
      <LinkButton href="/setup/restore" className="shrink-0">Restore a backup</LinkButton>
    </div>
  );
}

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (!isDesktop()) notFound();
  if (!(await (await import("@/lib/desktop/login")).desktopNeedsSetup())) redirect("/login");
  const { error } = await searchParams;
  const cloud = await cloudBusiness();
  if (cloud) return (
    <main className="flex min-h-screen items-center justify-center bg-app p-6">
      <div className="w-full max-w-[520px] rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
        <h1 className="text-[20px] font-semibold tracking-tight">{cloud.business} is on the website</h1>
        {cloud.sync
          ? <p className="mt-2 text-[13px] text-ink-soft">This PC hasn&apos;t finished downloading the business yet. Check the internet, then close and open the app again: it carries on where it stopped.</p>
          : <p className="mt-2 text-[13px] text-ink-soft">This PC can only work on it with cloud sync, and it isn&apos;t switched on for this business yet. Ask us to allow <b>B · Hub + cloud sync</b> (or C), then close and open the app again — it downloads the business by itself.</p>}
        <p className="mt-3 text-[12px] text-ink-soft">To use the website on this PC meanwhile: File › Change setup › the website.</p>
      </div>
    </main>
  );
  const reg = await registeredCompany();
  if (reg) {
    const c = reg.company;
    const country = countryByCode(c.country) ?? DEFAULT_COUNTRY;
    const taxLabel = taxWords({ countryId: country.id }).number;
    const row = (label: string, value: React.ReactNode) => (
      <div className="flex gap-3 border-b border-line py-1.5 last:border-0"><dt className="w-[92px] shrink-0 text-ink-soft">{label}</dt><dd className="min-w-0">{value || "—"}</dd></div>
    );
    return (
      <main className="flex min-h-screen items-center justify-center bg-app p-6">
        <form action={confirmAndStart} className="w-full max-w-[560px] rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
          <RestoreLink />
          <h1 className="text-[22px] font-semibold tracking-tight">Confirm your company</h1>
          <p className="mb-4 text-[12.5px] text-ink-soft">These details are from your Quikpair account. If anything is wrong, ask us to correct it — this PC takes the correction by itself.</p>
          {error && <div className="mb-3"><Alert>{error}</Alert></div>}
          <dl className="rounded-lg border border-line bg-zebra px-3 text-[13.5px]">
            {row("Business", <b>{c.name}</b>)}
            {row("Country", countryLabel(country))}
            {row(taxLabel, c.taxNumber && <span className="font-mono">{c.taxNumber}</span>)}
            {row("Shop", [c.shopName, c.state ? `${c.state}${c.stateCode ? ` (${c.stateCode})` : ""}` : null].filter(Boolean).join(" · "))}
            {row("Address", [c.address, c.phone && showPhone(c.phone, country)].filter(Boolean).join(" · "))}
            {row("Plan", `${reg.plan}${reg.paidUntil ? ` · valid until ${fmtDateShort(reg.paidUntil)}` : ""}`)}
          </dl>
          <h2 className="mb-2 mt-5 text-[12px] font-semibold uppercase tracking-wide text-ink-soft">Your sign-in on this PC — {c.ownerName}</h2>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Sign-in name" required><Input name="username" required autoCapitalize="none" defaultValue="owner" autoFocus /></Field>
            <Field label="PIN" required hint="4–8 digits, for quick sign-in"><Input name="pin" type="password" inputMode="numeric" required pattern="[0-9]{4,8}" /></Field>
            <Field label="Password" required hint="At least 8 characters"><Input name="password" type="password" required minLength={8} autoComplete="new-password" /></Field>
            <Field label="Password again" required><Input name="password2" type="password" required minLength={8} autoComplete="new-password" /></Field>
          </div>
          <Button type="submit" className="mt-5 !h-9 w-full">Confirm and start</Button>
        </form>
      </main>
    );
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-app p-6">
      <form action={setUp} className="w-full max-w-[560px] rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
        <RestoreLink />
        <h1 className="text-[22px] font-semibold tracking-tight">Set up this PC</h1>
        <p className="mb-5 text-[12.5px] text-ink-soft">Your business is kept on this computer, and works without internet. Other counters and tablets in the shop can use it over Wi-Fi.</p>
        {error && <div className="mb-3"><Alert>{error}</Alert></div>}
        <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-ink-soft">Business</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Business name" required><Input name="businessName" required autoFocus /></Field>
          <Field label="Shop name" required><Input name="shopName" required placeholder="e.g. Main counter" /></Field>
          <Field label="Country" required hint="Sets the currency, time zone and mobile number format">
            <Select name="countryId" defaultValue={DEFAULT_COUNTRY.id}>{activeCountries().map((c) => <option key={c.id} value={c.id}>{countryLabel(c)}</option>)}</Select>
          </Field>
          <Field label="State" hint="India only"><Input name="state" defaultValue="Kerala" /></Field>
          <Field label="GST state code" hint="India only · Kerala = 32"><Input name="stateCode" defaultValue="32" inputMode="numeric" /></Field>
          <Field label="GSTIN / tax no." hint="Optional"><Input name="gstin" className="font-mono uppercase" /></Field>
        </div>
        <h2 className="mb-2 mt-5 text-[12px] font-semibold uppercase tracking-wide text-ink-soft">Owner login</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Your name" required><Input name="firstName" required /></Field>
          <Field label="Username" required><Input name="username" required autoCapitalize="none" defaultValue="owner" /></Field>
          <Field label="Email" required><Input name="email" type="email" required /></Field>
          <Field label="PIN" required hint="4–8 digits, for quick sign-in"><Input name="pin" type="password" inputMode="numeric" required pattern="[0-9]{4,8}" /></Field>
          <Field label="Password" required hint="At least 8 characters"><Input name="password" type="password" required minLength={8} autoComplete="new-password" /></Field>
          <Field label="Password again" required><Input name="password2" type="password" required minLength={8} autoComplete="new-password" /></Field>
        </div>
        <Button type="submit" className="mt-5 !h-9 w-full">Create business and sign in</Button>
      </form>
    </main>
  );
}
