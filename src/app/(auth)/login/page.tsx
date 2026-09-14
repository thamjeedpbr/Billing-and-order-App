import { redirect } from "next/navigation";
import { supabaseServer, getSession } from "@/lib/auth/session";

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
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-bold">Sign in</h1>
      {error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <form action={signIn} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm">Email<input name="email" type="email" required className="rounded-md border px-3 py-3 text-base" /></label>
        <label className="flex flex-col gap-1 text-sm">Password<input name="password" type="password" required className="rounded-md border px-3 py-3 text-base" /></label>
        <button className="rounded-md bg-green-700 px-4 py-3 text-base font-semibold text-white">Sign in</button>
      </form>
    </main>
  );
}
