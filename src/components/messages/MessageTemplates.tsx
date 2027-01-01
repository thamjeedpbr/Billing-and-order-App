"use client";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { MESSAGES, fillMessage, type MessageKey } from "@/lib/message-templates";

/**
 * The shop's own wording (Settings › Message templates) for every send button. The layout passes only the messages the
 * shop changed; `fill("contact.reminder", {...})` is the text WhatsApp opens with. `{shop}` is the business's name
 * unless the caller has a better one (the job's shop).
 */
type Value = { edited: Partial<Record<MessageKey, string>>; shop: string };
const Ctx = createContext<Value>({ edited: {}, shop: "" });

export function MessageTemplatesProvider({ edited, shop, children }: Value & { children: ReactNode }) {
  const value = useMemo(() => ({ edited, shop }), [edited, shop]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export type FillMessage = (key: MessageKey, vars: Record<string, string | null | undefined>) => string;
export function useMessages() {
  const { edited, shop } = useContext(Ctx);
  return useMemo(() => {
    const text = (key: MessageKey) => edited[key] ?? MESSAGES[key].text;
    const fill: FillMessage = (key, vars) => fillMessage(text(key), { shop, ...vars });
    return { text, fill };
  }, [edited, shop]);
}
