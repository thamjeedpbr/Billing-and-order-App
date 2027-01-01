import { LookupForm } from "./LookupForm";

/**
 * Public repair lookup (modules/repair.md §8): no login. The customer types the job number and the last 4 digits of
 * their mobile and lands on that job's tracking page. Never lists jobs and never searches by mobile alone (docs/25 D8).
 * The proxy only refreshes the session cookie (src/proxy.ts) — it never redirects — so `/t` is public like `/t/<token>`.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Find my repair", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default function RepairLookup() {
  return (
    <div className="mx-auto max-w-[420px] px-4">
      <article className="overflow-hidden rounded-2xl bg-white shadow-[0_8px_24px_rgba(16,24,40,.12)]">
        <header className="bg-gradient-to-br from-[#1f45d1] to-[#1e3a8a] px-5 py-5 text-white">
          <h1 className="text-[20px] font-semibold">Find my repair</h1>
          <div className="mt-1 text-[13.5px] opacity-90">See the status, bill and warranty of your repair.</div>
        </header>
        <div className="p-5"><LookupForm /></div>
      </article>
    </div>
  );
}
