"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { colorVars, INSTALL_QUIET_MS, TABLE_REMEMBERED_MS, type GuestMenuData } from "@/lib/qr-menu/rules";
import { GuestMenu, Sheet } from "./GuestMenu";

/** Chrome's own install question, kept until our button is pressed (caught early by the page's small script). */
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
declare global { interface Window { __qmInstall?: InstallEvent | null } }

const read = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? "null") as T | null; } catch { return null; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked: nothing is remembered */ } };

/**
 * docs/41 §3a — the public page around the menu: remembers the scanned table for 4 hours (the installed menu opens
 * without one), and offers to install on the first visit.
 */
export function GuestPage({ menu, table, token, businessId, install }: { menu: GuestMenuData; table: string | null; token: string; businessId: number; install: boolean }) {
  const [at, setAt] = useState(table);
  const [how, setHow] = useState<"ask" | "ios" | null>(null);
  const [sheet, setSheet] = useState(false);
  const quiet = `qm:install:${businessId}`, place = `qm:table:${businessId}`;

  useEffect(() => {
    if (table) write(place, { token, name: table, at: Date.now() });
    else {
      const seen = read<{ name: string; at: number }>(place);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- this phone's own memory, read once after loading
      if (seen && typeof seen.name === "string" && Date.now() - seen.at < TABLE_REMEMBERED_MS) setAt(seen.name);
    }
  }, [table, token, place]);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/m/sw.js", { scope: "/m/" }).catch(() => undefined);
    if (!install) return;
    const app = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    if (app) return;
    const offer = (kind: "ask" | "ios") => { setHow(kind); const closed = read<number>(quiet); if (!closed || Date.now() - closed > INSTALL_QUIET_MS) setSheet(true); };
    // iPhone and iPad have no install question: the sheet shows the two steps instead
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const ready = () => { if (window.__qmInstall) offer("ask"); };
    const done = () => { window.__qmInstall = null; setHow(null); setSheet(false); };
    const t = setTimeout(() => (ios ? offer("ios") : ready()), 1200);
    window.addEventListener("qm-install", ready); window.addEventListener("appinstalled", done);
    return () => { clearTimeout(t); window.removeEventListener("qm-install", ready); window.removeEventListener("appinstalled", done); };
  }, [install, quiet]);

  const close = () => { write(quiet, Date.now()); setSheet(false); };
  const go = async () => {
    const e = window.__qmInstall; close(); if (!e) return;
    window.__qmInstall = null; // the browser lets it be asked once
    await e.prompt(); await e.userChoice.catch(() => null); setHow(null);
  };
  return (
    <div style={{ position: "relative" }}>
      <GuestMenu menu={menu} table={at} page>{how && <button type="button" onClick={() => setSheet(true)}>Install this menu</button>}</GuestMenu>
      {sheet && how && (
        <Sheet vars={colorVars(menu.colors) as CSSProperties} label="Install this menu" onClose={close}>
          <h2>Keep this menu on your phone</h2>
          <p>Open it from your home screen, like an app. The menu works without installing too.</p>
          {how === "ask" ? <button type="button" className="qm-big" onClick={go}>Install</button>
            : <ol className="qm-steps"><li>Tap <b>Share</b> in your browser&apos;s bar.</li><li>Tap <b>Add to Home Screen</b>.</li></ol>}
          <button type="button" className="qm-big is-plain" onClick={close}>Not now</button>
        </Sheet>
      )}
    </div>
  );
}
