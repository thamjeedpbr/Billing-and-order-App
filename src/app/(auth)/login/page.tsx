import { redirect } from "next/navigation";
import { supabaseServer, getSession } from "@/lib/auth/session";
import { landingPath } from "@/lib/auth/landing";
import { Alert, Button, Field, Input } from "@/components/ui";

async function signIn(formData: FormData) {
  "use server";
  const sb = await supabaseServer();
  const { error } = await sb.auth.signInWithPassword({ email: String(formData.get("email")), password: String(formData.get("password")) });
  if (error) redirect(`/login?error=${encodeURIComponent(error.message)}`);
  const s = await getSession();
  const next = String(formData.get("next") ?? "");
  // Same-site paths only: "/\\evil.com" and "//evil.com" both leave the site once the browser normalises them.
  const safeNext = /^\/(?![\/\\])[^\\\s]*$/.test(next);
  redirect(s ? (safeNext ? next : await landingPath(s)) : "/login?error=No%20app%20user%20linked%20to%20this%20login");
}

const POINTS = ["Counter billing with kitchen & cutting stations", "Stock, batches and FIFO costing", "GST invoices, statements on WhatsApp", "Works on tablet, desktop and phone"];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const existing = await getSession();
  if (existing) redirect(await landingPath(existing));
  const { error, next } = await searchParams;
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-title p-10 text-white lg:flex">
        <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full bg-brand/30 blur-3xl" /><div className="absolute -bottom-40 -left-20 h-96 w-96 rounded-full bg-accent/20 blur-3xl" />
        <div className="relative flex items-center gap-2 text-[14px] font-semibold"><span className="flex h-7 w-7 items-center justify-center rounded-md bg-brand text-[13px] font-bold">B</span>Billing &amp; Order</div>
        <div className="relative">
          <h1 className="max-w-md text-[34px] font-semibold leading-tight tracking-tight">Run the counter, the kitchen and the books from one screen.</h1>
          <ul className="mt-6 flex flex-col gap-2 text-[13.5px] text-white/75">{POINTS.map((p) => <li key={p} className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-accent" />{p}</li>)}</ul>
        </div>
        <p className="relative text-[11.5px] text-white/40">Cloudflare · Supabase · Mumbai region</p>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-[360px]">
          <div className="mb-6 flex items-center gap-2 text-[14px] font-semibold lg:hidden"><span className="flex h-7 w-7 items-center justify-center rounded-md bg-brand text-[13px] font-bold text-white">B</span>Billing &amp; Order</div>
          <h2 className="text-[22px] font-semibold tracking-tight">Sign in</h2>
          <p className="mb-5 text-[12.5px] text-ink-soft">Use the email and password your admin gave you.</p>
          <form action={signIn} className="flex flex-col gap-3">{next && <input type="hidden" name="next" value={next} />}
            {error && <Alert>{error}</Alert>}
            <Field label="Email" required><Input name="email" type="email" required autoFocus autoComplete="username" className="!h-9" /></Field>
            <Field label="Password" required><Input name="password" type="password" required autoComplete="current-password" className="!h-9" /></Field>
            <Button type="submit" className="mt-1 !h-9 w-full">Sign in <span className="kbd !border-white/40 !bg-white/15 !text-white">↵</span></Button>
          </form>
          <p className="mt-6 text-[11.5px] text-ink-soft">Forgot your password? Ask your admin to reset it under Settings → Users.</p>
        </div>
      </section>
    </main>
  );
}
