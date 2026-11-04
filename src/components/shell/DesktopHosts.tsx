"use client";
import { useEffect } from "react";
import { desktop } from "@/lib/desktop";
import type { OfflineHosts } from "@/lib/offline-hosts";

/**
 * On the website inside the desktop app: hand the company's shop PC list to the shell (docs/18 §7d), so the counter
 * knows where to go when the internet drops. Renders nothing; in a browser it does nothing.
 */
export function DesktopHosts({ business, name, hosts }: { business: string; name: string; hosts: OfflineHosts }) {
  const key = JSON.stringify([business, name, hosts]);
  useEffect(() => { void desktop()?.rememberHosts?.({ business, name, ...hosts }); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
