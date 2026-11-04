"use client";
import { useSyncExternalStore } from "react";
import { desktop } from "@/lib/desktop";
import { Icon } from "./icons";

const none = () => () => {};
const read = () => { const c = desktop()?.connection?.(); return c ? `${c.mode}|${c.label}` : ""; };

/**
 * The Android tablet app only (docs/23): how it is connected — Online or a shop PC — and the screen to change it. On the
 * sign-in page (no sign-in needed to switch) and in the user menu.
 */
export function ConnectionSwitch({ variant }: { variant: "login" | "menu" }) {
  const v = useSyncExternalStore(none, read, () => "");
  if (!v) return null;
  const label = v.slice(v.indexOf("|") + 1);
  const change = () => desktop()?.changeConnection?.();
  if (variant === "menu") return (
    <button type="button" onClick={change} className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left hover:bg-brand-soft">
      <Icon name="wifi" className="h-4 w-4 text-ink-soft" /><span className="min-w-0"><span className="block">Change connection</span><span className="block truncate text-[11.5px] text-ink-soft">{label}</span></span>
    </button>
  );
  return (
    <p className="mt-4 flex items-center gap-1.5 text-[12px] text-ink-soft">
      <Icon name="wifi" className="h-3.5 w-3.5" />This tablet: {label} · <button type="button" onClick={change} className="text-brand hover:underline">Change</button>
    </p>
  );
}
