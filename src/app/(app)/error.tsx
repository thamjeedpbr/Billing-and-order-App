"use client";
import Link from "next/link";
import { unstable_isUnrecognizedActionError as isOldVersion } from "next/navigation";
import { REFUSED } from "@/lib/refusal";

const BTN = "rounded-md border border-line px-3 py-1.5 hover:bg-sel";
const MAIN = "rounded-md bg-brand px-3 py-1.5 font-medium text-white hover:opacity-90";

/**
 * A screen inside the app that failed to open, or broke while saving. Says which it was: the website was updated while
 * the screen stayed open (the new version refuses what the old screen sends, so nothing was saved and only a reload
 * helps), no permission, a read-only plan, or a real fault. The real error is in the server log; production hides its text here.
 */
export default function AppError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const why = error.digest; // read before the check below, which narrows `error`
  const home = <Link href="/" className={BTN}>Home</Link>;
  const [title, text, buttons] =
    isOldVersion(error) ? ["The app was updated", "This screen was still on the old version, so your last entry was not saved. Reload, then enter it again.",
      <button key="b" type="button" onClick={() => window.location.reload()} className={MAIN}>Reload</button>]
    : why === REFUSED.permission ? ["You don't have access to this screen", "Your role doesn't include it. Ask your admin if you need it.", home]
    : why === REFUSED.readOnly ? ["Your plan is read-only", "You can view and print, but not enter anything new until the plan is renewed.",
      <>{home}<Link href="/settings/subscription" className={MAIN}>Subscription</Link></>]
    : ["Something went wrong", "This screen couldn't be shown. If you were saving something, check whether it was saved before entering it again.",
      <><button type="button" onClick={() => retry()} className={MAIN}>Try again</button>{home}</>];
  return (
    <div role="alert" className="mx-auto mt-16 max-w-md rounded-lg border border-line bg-white p-6 text-center shadow-[var(--shadow)]">
      <h1 className="text-[18px] font-semibold">{title}</h1>
      <p className="mt-2 text-[13px] text-ink-soft">{text}</p>
      <div className="mt-4 flex justify-center gap-2 text-[13px]">{buttons}</div>
    </div>
  );
}
