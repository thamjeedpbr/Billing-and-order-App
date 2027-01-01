import Link from "next/link";
import { ConnectionSwitch } from "@/components/shell/ConnectionSwitch";

/**
 * A business whose own database can't be used right now (docs/20): offline only (desktop PCs), being set up, being
 * updated after a new version, or set-up failed. The app layout and the sign-in send people here instead of an error.
 */
export const dynamic = "force-dynamic";
const TEXT: Record<string, { title: string; body: string }> = {
  offline_only: { title: "This business runs on its own PCs", body: "Its data is kept on the shop's desktop app, not online. Open the Quikpair ERP app on the shop's computer — on a tablet, tap Change below and pick the shop PC." },
  moving: { title: "This business is moving to its shop PC", body: "The website is closed for it while its data is brought over. Keep billing on the shop PC, and on tablets and counters connected to it." },
  returning: { title: "This business is coming back online", body: "The website opens once the shop PC has sent everything. Keep billing on the shop PC, and on tablets and counters connected to it." },
  setting_up: { title: "Your business is being set up", body: "This takes a minute. Try again shortly." },
  updating: { title: "Being updated", body: "We're bringing your business to the new version. This usually takes a minute — try again shortly." },
  failed: { title: "Your business isn't available", body: "Setting up its database didn't finish. We've been told — please contact us." },
  disabled: { title: "This business is switched off", body: "Its account has been paused. Please contact us to turn it back on." },
};

export default async function Unavailable({ searchParams }: { searchParams: Promise<{ r?: string }> }) {
  const { r } = await searchParams;
  const t = TEXT[r ?? ""] ?? TEXT.updating!;
  return (
    <main className="flex min-h-screen items-center justify-center bg-app p-6">
      <div className="max-w-md rounded-lg border border-line bg-white p-6 text-center shadow-[var(--shadow)]">
        <h1 className="text-[18px] font-semibold">{t.title}</h1>
        <p className="mt-2 text-[13px] text-ink-soft">{t.body}</p>
        <div className="mt-4 flex justify-center gap-2 text-[13px]">
          <Link href="/" className="rounded-md border border-line px-3 py-1.5 hover:bg-sel">Try again</Link>
          <a href="/logout" className="rounded-md border border-line px-3 py-1.5 hover:bg-sel">Sign out</a>
        </div>
        <div className="flex justify-center"><ConnectionSwitch variant="login" /></div>
      </div>
    </main>
  );
}
