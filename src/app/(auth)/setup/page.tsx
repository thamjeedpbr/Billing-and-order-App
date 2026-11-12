import { notFound, redirect } from "next/navigation";
import { isDesktop } from "@/lib/runtime";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { activeCountries, countryLabel, DEFAULT_COUNTRY } from "@/lib/countries";

// per request: the desktop app checks its own database for first-run setup before anything else
export const dynamic = "force-dynamic";

/** Desktop app, first run: create the business on this PC (docs/18 §0 setup A). Not reachable on the hosted app. */
async function setUp(formData: FormData) {
  "use server";
  if (!isDesktop()) notFound();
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
