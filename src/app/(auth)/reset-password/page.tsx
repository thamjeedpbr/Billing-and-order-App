import { redirect } from "next/navigation";
import { isDesktop } from "@/lib/runtime";
import { supabaseServer } from "@/lib/auth/session";
import { Alert, Button, Field, Input } from "@/components/ui";
import { Wordmark } from "@/components/brand/Logo";

export const dynamic = "force-dynamic";

const back = (token: string, msg: string) => `/reset-password?token_hash=${encodeURIComponent(token)}&error=${encodeURIComponent(msg)}`;

async function setPassword(formData: FormData) {
  "use server";
  if (isDesktop()) redirect("/login");
  const token = String(formData.get("token_hash") ?? "");
  const p1 = String(formData.get("password") ?? ""), p2 = String(formData.get("confirm") ?? "");
  // checked before the link is used: it works only once
  if (p1.length < 8) redirect(back(token, "At least 8 characters"));
  if (p1 !== p2) redirect(back(token, "The two passwords don't match"));
  const sb = await supabaseServer();
  const { error } = await sb.auth.verifyOtp({ type: "recovery", token_hash: token });
  if (error) redirect("/forgot-password?error=expired");
  const { error: upd } = await sb.auth.updateUser({ password: p1 });
  await sb.auth.signOut();
  if (upd) redirect(`/login?error=${encodeURIComponent(`Couldn't change the password: ${upd.message}`)}`);
  redirect("/login?reset=1");
}

/** The link from the reset email (docs/12 §6a): choose a new password, then sign in with it. */
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token_hash?: string; error?: string }> }) {
  if (isDesktop()) redirect("/login");
  const { token_hash, error } = await searchParams;
  if (!token_hash) redirect("/forgot-password");
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-[360px]">
        <div className="mb-6"><Wordmark className="text-[22px]" /></div>
        <h2 className="text-[22px] font-semibold tracking-tight">Choose a new password</h2>
        <p className="mb-5 text-[12.5px] text-ink-soft">At least 8 characters. You&apos;ll sign in with it next.</p>
        <form action={setPassword} className="flex flex-col gap-3">
          <input type="hidden" name="token_hash" value={token_hash} />
          {error && <Alert>{error}</Alert>}
          <Field label="New password" required><Input name="password" type="password" required minLength={8} autoFocus autoComplete="new-password" className="!h-9" /></Field>
          <Field label="Same password again" required><Input name="confirm" type="password" required minLength={8} autoComplete="new-password" className="!h-9" /></Field>
          <Button type="submit" className="mt-1 !h-9 w-full">Save password</Button>
        </form>
      </div>
    </main>
  );
}
