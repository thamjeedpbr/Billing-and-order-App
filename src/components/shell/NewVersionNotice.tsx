"use client";
import { useEffect, useState } from "react";
import { OLD_VERSION_EVENT } from "@/lib/old-version";

const MINE = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const EVERY_MS = 5 * 60_000;

/**
 * The website was updated while this screen stayed open (a browser tab, the tablet app, the desktop app showing the
 * website): it keeps running the old code until it is reloaded. Every 5 minutes, and on coming back to the screen,
 * ask /api/version which build the server runs; when it differs, offer a Reload. Never reloads by itself — a bill
 * being typed must not be lost. A call the server refused as too old shows it at once (lib/old-version.ts). It sits above
 * the full-screen POS and its bottom bar, and under the sheets, so a pay or weigh keypad is never covered. The desktop and tablet apps' own installers have their own "Update available".
 */
export function NewVersionNotice() {
  const [newer, setNewer] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const refused = () => { setNewer(true); setHidden(false); };
    window.addEventListener(OLD_VERSION_EVENT, refused);
    return () => window.removeEventListener(OLD_VERSION_EVENT, refused);
  }, []);

  useEffect(() => {
    if (MINE === "dev") return;
    let last = 0;
    let stop = false;
    const check = async () => {
      if (stop || document.visibilityState !== "visible" || Date.now() - last < 60_000) return;
      last = Date.now();
      try {
        const r = await fetch("/api/version", { cache: "no-store", credentials: "same-origin" });
        if (!r.ok) return;
        const { build } = (await r.json()) as { build?: string };
        if (build && build !== "dev" && build !== MINE) { setNewer(true); stop = true; }
      } catch { /* offline or signed out: try again later */ }
    };
    const t = setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check); };
  }, []);

  if (!newer || hidden) return null;
  return (
    <div role="status" className="fixed bottom-20 left-1/2 z-[140] flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-[#c9d9f8] bg-white px-3 py-2 text-[13px] text-ink shadow-lg print:hidden">
      <span><b>A new version of the app is out.</b> <span className="text-ink-soft">Reload to use it — save what you are typing first.</span></span>
      <button type="button" onClick={() => window.location.reload()} className="shrink-0 rounded-md bg-brand px-3 py-1 font-medium text-white hover:opacity-90">Reload</button>
      <button type="button" onClick={() => setHidden(true)} aria-label="Later" className="shrink-0 rounded-md px-1.5 py-1 text-ink-soft hover:bg-sel">Later</button>
    </div>
  );
}
