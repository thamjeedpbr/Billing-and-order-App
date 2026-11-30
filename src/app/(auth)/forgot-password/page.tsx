import { redirect } from "next/navigation";
import { isDesktop } from "@/lib/runtime";
import { Alert, Button, Field, Input } from "@/components/ui";
import { Wordmark } from "@/components/brand/Logo";

export const dynamic = "force-dynamic";

async function requestLink(formData: FormData) {
  "use server";
  if (isDesktop()) redirect("/login");
  const { requestPasswordReset } = await import("@/lib/services/password-reset");
  const r = await requestPasswordReset(String(formData.get("email") ?? ""));
  redirect(r === "not_configured" ? "/forgot-password?error=email" : "/forgot-password?sent=1");
}

/** "Forgot password?" (docs/12 §6a): emails a one-time link to choose a new password. */
export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ sent?: string; error?: string }> }) {
  if (isDesktop()) redirect("/login");
  const { sent, error } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-[360px]">
        <div className="mb-6"><Wordmark className="text-[22px]" /></div>
        <h2 className="text-[22px] font-semibold tracking-tight">Forgot your password?</h2>
        <p className="mb-5 text-[12.5px] text-ink-soft">Type the email you sign in with. We&apos;ll send a link to choose a new password.</p>
        {sent ? (
          <Alert tone="success">If that email has a login, a link is on its way. It works once, for an hour — check spam too.</Alert>
        ) : (
          <form action={requestLink} className="flex flex-col gap-3">
            {error === "expired" && <Alert>That link has expired or was already used. Ask for a new one.</Alert>}
            {error === "email" && <Alert>Email isn&apos;t set up on this server yet. Ask your admin to reset your password under Settings → Users.</Alert>}
            <Field label="Email" required><Input name="email" type="email" required autoFocus autoComplete="username" className="!h-9" /></Field>
            <Button type="submit" className="mt-1 !h-9 w-full">Send link</Button>
          </form>
        )}
        <p className="mt-6 text-[12px]"><a className="text-brand hover:underline" href="/login">Back to sign in</a></p>
      </div>
    </main>
  );
}
