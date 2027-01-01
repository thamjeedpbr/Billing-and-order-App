import { redirect } from "next/navigation";
import { supabaseServer, getSession, clearImpersonation } from "@/lib/auth/session";
import { landingPath } from "@/lib/auth/landing";
import { isDesktop } from "@/lib/runtime";
import { Alert, Button, Field, Input } from "@/components/ui";
import { ConnectionSwitch } from "@/components/shell/ConnectionSwitch";
import { Wordmark } from "@/components/brand/Logo";

export const metadata = {
  title: "Sign in — Quikpair ERP",
  description: "Sign in to Quikpair ERP: offline-capable POS, stock, purchases, accounts and GST for retail, wholesale, manufacturing and food shops.",
  alternates: { canonical: "https://erp.quikpair.com/login" },
};

// per request: the desktop app checks its own database for first-run setup before anything else
export const dynamic = "force-dynamic";

async function signIn(formData: FormData) {
  "use server";
  const next = String(formData.get("next") ?? "");
  // Same-site paths only: "/\\evil.com" and "//evil.com" both leave the site once the browser normalises them.
  const safeNext = /^\/(?![\/\\])[^\\\s]*$/.test(next);
  const again = safeNext ? `&next=${encodeURIComponent(next)}` : ""; // a wrong password must not lose the page asked for
  if (isDesktop()) {
    const { desktopSignIn, LOCK_MINUTES } = await import("@/lib/desktop/login");
    const pin = formData.get("method") === "pin";
    const r = await desktopSignIn(String(formData.get("email") ?? ""), String(formData.get(pin ? "pin" : "password") ?? ""), pin ? "pin" : "password");
    const msg = r === "locked" ? `Too many wrong tries — sign-in for this name is paused for ${LOCK_MINUTES} minutes` : pin ? "Wrong username or PIN" : "Wrong email / username or password";
    if (r !== "ok") redirect(`/login?error=${encodeURIComponent(msg)}${pin ? "&method=pin" : ""}${again}`);
  } else {
    await clearImpersonation(); // a fresh sign-in is always as yourself
    const sb = await supabaseServer();
    const { error } = await sb.auth.signInWithPassword({ email: String(formData.get("email")), password: String(formData.get("password")) });
    if (error) redirect(`/login?error=${encodeURIComponent(error.message)}${again}`);
  }
  const s = await getSession().catch(async (e) => {
    const { TenantUnavailableError } = await import("@/lib/db/tenant");
    if (e instanceof TenantUnavailableError) redirect(`/unavailable?r=${e.reason}`);
    throw e;
  });
  redirect(s ? (safeNext ? next : await landingPath(s)) : "/login?error=No%20app%20user%20linked%20to%20this%20login");
}

const POINTS = ["Counter billing with kitchen & cutting stations", "Stock, batches and FIFO costing", "GST invoices, statements on WhatsApp", "Works on tablet, desktop and phone"];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string; method?: string; reset?: string }> }) {
  const desktop = isDesktop();
  if (desktop && (await (await import("@/lib/desktop/login")).desktopNeedsSetup())) redirect("/setup");
  const existing = await getSession().catch(() => null); // an unavailable business still gets the sign-in page
  if (existing) redirect(await landingPath(existing));
  // <subdomain>.quikpair.com: the business's own sign-in page (docs/20 §3)
  const hostBusiness = desktop ? null : await (await import("@/lib/db/tenant")).businessForHost();
  const { error, next, method, reset } = await searchParams;
  const pin = desktop && method === "pin";
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-title p-10 text-white lg:flex">
        <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full bg-brand/30 blur-3xl" /><div className="absolute -bottom-40 -left-20 h-96 w-96 rounded-full bg-accent/20 blur-3xl" />
        <div className="relative"><Wordmark tone="light" className="text-[24px]" /></div>
        <div className="relative">
          <h1 className="max-w-md text-[34px] font-semibold leading-tight tracking-tight">Run the counter, the kitchen and the books from one screen.</h1>
          <ul className="mt-6 flex flex-col gap-2 text-[13.5px] text-white/75">{POINTS.map((p) => <li key={p} className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-accent" />{p}</li>)}</ul>
        </div>
        <div aria-hidden className="h-5" />{/* keeps the headline in the middle (justify-between) */}
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-[360px]">
          <div className="mb-6 lg:hidden"><Wordmark className="text-[22px]" /></div>
          <h2 className="text-[22px] font-semibold tracking-tight">{hostBusiness ? `Sign in to ${hostBusiness.name}` : "Sign in"}</h2>
          <p className="mb-5 text-[12.5px] text-ink-soft">{pin ? "Use your username and the PIN your admin set for you." : desktop ? "Use your email or username and password." : "Use the email and password your admin gave you."}</p>
          <form action={signIn} className="flex flex-col gap-3">{next && <input type="hidden" name="next" value={next} />}<input type="hidden" name="method" value={pin ? "pin" : "password"} />
            {error && <Alert>{error}</Alert>}
            {reset && !error && <Alert tone="success">Password changed — sign in with the new one.</Alert>}
            <Field label={pin ? "Username" : desktop ? "Email or username" : "Email"} required><Input name="email" type={desktop ? "text" : "email"} required autoFocus autoComplete="username" className="!h-9" /></Field>
            {pin
              ? <Field label="PIN" required><Input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4,8}" required autoComplete="off" className="!h-9" /></Field>
              : <Field label="Password" required><Input name="password" type="password" required autoComplete="current-password" className="!h-9" /></Field>}
            <Button type="submit" className="mt-1 !h-9 w-full">Sign in <span className="kbd !border-white/40 !bg-white/15 !text-white">↵</span></Button>
          </form>
          {desktop && <p className="mt-4 text-[12px]"><a className="text-brand hover:underline" href={`/login?method=${pin ? "password" : "pin"}${next ? `&next=${encodeURIComponent(next)}` : ""}`}>{pin ? "Sign in with password instead" : "Sign in with PIN instead"}</a></p>}
          {desktop
            ? <p className="mt-6 text-[11.5px] text-ink-soft">Forgot your password? Ask your admin to reset it under Settings → Users.</p>
            : <p className="mt-4 text-[12px]"><a className="text-brand hover:underline" href="/forgot-password">Forgot password?</a></p>}
          <p className="mt-2 text-[11.5px]"><a href="/privacy" className="text-ink-soft underline-offset-2 hover:text-brand hover:underline">Privacy policy</a></p>
          <ConnectionSwitch variant="login" />
        </div>
      </section>
    </main>
  );
}
