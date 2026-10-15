"use client";
import Link from "next/link";

/**
 * A screen that failed to open inside the app — most often one this user may not use, or one closed because the plan
 * is read-only (the banner above says so). The real error is in the server log; production hides its text here.
 */
export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-line bg-white p-6 text-center shadow-[var(--shadow)]">
      <h1 className="text-[18px] font-semibold">This screen isn&apos;t available</h1>
      <p className="mt-2 text-[13px] text-ink-soft">You may not have access to it, or your plan is read-only right now. If you think it should work, try again or ask your admin.</p>
      <div className="mt-4 flex justify-center gap-2 text-[13px]">
        <button onClick={reset} className="rounded-md border border-line px-3 py-1.5 hover:bg-sel">Try again</button>
        <Link href="/" className="rounded-md border border-line px-3 py-1.5 hover:bg-sel">Home</Link>
        <Link href="/settings/subscription" className="rounded-md border border-line px-3 py-1.5 hover:bg-sel">Subscription</Link>
      </div>
    </div>
  );
}
