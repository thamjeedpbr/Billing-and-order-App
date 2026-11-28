"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";
import { whatsappUnread } from "@/lib/services/whatsapp-actions";

/**
 * docs/31 §B4 — the unread count beside "WhatsApp" in the menus. One count for the whole shell (top bar, menus and the
 * sidebar show the same number), kept fresh by the inbox's live topic; the inbox nudges it when a chat is read.
 */
const Ctx = createContext<number | null>(null);
export const WA_UNREAD_EVENT = "wa:unread";

export function WhatsappUnreadProvider({ topic, initial, children }: { topic: LiveChannel | null; initial: number; children: React.ReactNode }) {
  const [n, setN] = useState(initial);
  const load = useCallback(async () => { const r = await whatsappUnread({}); if (r.ok) setN(r.data.count); }, []);
  useLiveUpdates(topic, () => void load());
  useEffect(() => {
    const on = () => void load();
    window.addEventListener(WA_UNREAD_EVENT, on);
    return () => window.removeEventListener(WA_UNREAD_EVENT, on);
  }, [load]);
  return <Ctx.Provider value={topic ? n : null}>{children}</Ctx.Provider>;
}

export function UnreadBadge({ onBlue }: { onBlue?: boolean }) {
  const n = useContext(Ctx);
  if (!n) return null;
  return (
    <span aria-label={`${n} unread`} className={`ml-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-bold leading-[18px] ${onBlue ? "bg-white text-brand" : "bg-brand text-white"}`}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
