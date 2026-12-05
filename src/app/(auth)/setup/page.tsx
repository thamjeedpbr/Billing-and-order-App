import { notFound, redirect } from "next/navigation";
import { isDesktop } from "@/lib/runtime";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { activeCountries, countryLabel, DEFAULT_COUNTRY } from "@/lib/countries";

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

/** Desktop app, first run: create the business on this PC (docs/18 §0 setup A). Not reachable on the hosted app. */
async function setUp(formData: FormData) {
  "use server";
  if (!isDesktop()) notFound();
  if (await cloudBusiness()) redirect("/setup");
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
  return (
    <main className="flex min-h-screen items-center justify-center bg-app p-6">
      <form action={setUp} className="w-full max-w-[560px] rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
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
