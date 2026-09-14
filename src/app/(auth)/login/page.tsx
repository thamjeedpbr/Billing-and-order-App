import { redirect } from "next/navigation";
import { supabaseServer, getSession } from "@/lib/auth/session";
import { Alert, Button, Field, Input } from "@/components/ui";

async function signIn(formData: FormData) {
  "use server";
  const sb = await supabaseServer();
  const { error } = await sb.auth.signInWithPassword({ email: String(formData.get("email")), password: String(formData.get("password")) });
  redirect(error ? `/login?error=${encodeURIComponent(error.message)}` : "/dashboard");
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getSession()) redirect("/dashboard");
  const { error } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <section className="w-full max-w-[380px] rounded-[3px] border border-line bg-white shadow-[0_8px_30px_rgba(0,0,0,.15)]">
        <header className="flex h-8 items-center bg-brand px-3 text-[12.5px] font-semibold text-white">Billing &amp; Order — Sign in</header>
        <form action={signIn} className="flex flex-col gap-3 p-5">
          {error && <Alert>{error}</Alert>}
          <Field label="Email" required><Input name="email" type="email" required autoFocus autoComplete="username" /></Field>
          <Field label="Password" required><Input name="password" type="password" required autoComplete="current-password" /></Field>
          <div className="mt-1 flex items-center justify-between"><span className="text-[11.5px] text-ink-soft">Press Enter to sign in</span><Button type="submit">Sign in</Button></div>
        </form>
      </section>
    </main>
  );
}
