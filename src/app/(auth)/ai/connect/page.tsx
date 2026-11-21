import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { Button } from "@/components/ui";
import { Wordmark } from "@/components/brand/Logo";
import { findClient, readTicket } from "@/lib/mcp/oauth";
import { clientDisplay } from "@/lib/mcp/oauth-rules";
import { consentBlocker } from "@/lib/mcp/consent";
import { decideConsent } from "@/lib/services/oauth-consent";

/**
 * docs/26 slice 2 — the consent screen an AI app sends you to (via /oauth/authorize). Shows who is asking (a name that
 * claims a known brand from a foreign address is shown as "Unverified app"), who it will act as, and the access level.
 */
export const dynamic = "force-dynamic";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-app p-6">
      <div className="w-full max-w-[440px] rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
        <div className="mb-4"><Wordmark className="text-[18px]" /></div>
        {children}
      </div>
    </main>
  );
}
const Note = ({ title, body }: { title: string; body: string }) => <Shell><h1 className="text-[18px] font-semibold">{title}</h1><p className="mt-2 text-[13px] text-ink-soft">{body}</p></Shell>;

export default async function ConnectPage({ searchParams }: { searchParams: Promise<{ t?: string; expired?: string; denied?: string }> }) {
  if (isDesktop()) return <Note title="Connect from the website" body="AI assistants connect to the website, not to the shop PC." />;
  const { t: raw, denied } = await searchParams;
  if (denied) return <Note title="Not connected" body="You didn't allow it, so nothing was connected. You can close this tab." />;
  const t = await readTicket(raw);
  const client = t ? await findClient(t.c) : null;
  if (!t || !client) return <Note title="This sign-in link has expired" body="Go back to your AI app and start connecting again." />;

  const session = await getSession().catch(() => null);
  if (!session) redirect(`/login?next=${encodeURIComponent(`/ai/connect?t=${raw}`)}`);
  const blocked = consentBlocker(session);
  if (blocked) return <Note title="Can't connect" body={blocked} />;

  const who = clientDisplay(client.name, client.redirectUris);
  const userName = `${session.user.firstName} ${session.user.lastName ?? ""}`.trim();
  return (
    <Shell>
      <h1 className="text-[18px] font-semibold leading-snug">Connect <span className={who.verified ? "" : "text-stop"}>{who.title}</span>?</h1>
      {!who.verified && who.claimed !== who.title && (
        <p className="mt-2 rounded-md border border-[#f3c6c6] bg-stop-soft p-2 text-[12.5px] text-stop">It calls itself “{who.claimed}”, but we can&apos;t confirm that. Only continue if you started connecting it yourself just now.</p>
      )}
      <p className="mt-2 text-[12.5px] text-ink-soft">
        {who.local ? <>Sends you back to {who.host === "this computer" ? "an app on this computer" : `the “${who.host}” app`}.</> : <>Sends you back to <b className="text-ink">{who.host}</b>.</>}
      </p>
      <p className="mt-3 text-[13px]">It will work as <b>{userName}</b> in <b>{session.business!.name}</b>, with your permissions — never more.{" "}
        {/* a plain <a>: /logout signs out only on a real page load, never on a prefetch */}
        <a href={`/logout?next=${encodeURIComponent(`/ai/connect?t=${raw}`)}`} className="text-[12.5px] font-medium text-accent hover:underline">Not you? Use another account</a></p>

      <form action={decideConsent} className="mt-4 flex flex-col gap-3">
        <input type="hidden" name="t" value={raw} />
        <fieldset className="flex flex-col gap-2 text-[13px]">
          <legend className="mb-1 text-[12px] font-semibold text-ink-soft">Access</legend>
          <label className="flex items-start gap-2 rounded-md border border-line p-2">
            <input type="radio" name="access" value="read" defaultChecked className="mt-0.5" />
            <span><b>Read only</b><br /><span className="text-ink-soft">Look things up and answer questions about your numbers.</span></span>
          </label>
          <label className={`flex items-start gap-2 rounded-md border border-line p-2 ${t.a === "read" ? "opacity-50" : ""}`}>
            <input type="radio" name="access" value="write" disabled={t.a === "read"} className="mt-0.5" />
            <span><b>Read &amp; write</b><br /><span className="text-ink-soft">{t.a === "read" ? "This app asked for read only." : "Also create and change records your role allows. It asks you before every change."}</span></span>
          </label>
        </fieldset>
        <div className="flex gap-2">
          <Button type="submit" name="decision" value="approve" className="flex-1 !h-9">Allow</Button>
          <Button type="submit" name="decision" value="deny" variant="secondary" className="flex-1 !h-9">Don&apos;t allow</Button>
        </div>
      </form>
      <p className="mt-4 text-[11.5px] text-ink-soft">You can disconnect it any time in Settings › AI assistants.</p>
    </Shell>
  );
}
