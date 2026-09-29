"use client";
import { useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";

/** Copy / Open for a display screen link. `path` is app-relative (a signed `/queue/…?k=` or `/kds/…`). */
export function ScreenLinkButtons({ path, what }: { path: string; what: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}${path}`); } catch { toast("Could not copy — use Open and copy from the address bar"); return; }
    setCopied(true); toast(`${what} link copied`);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="flex shrink-0 gap-1">
      <Button type="button" variant="secondary" className="!h-7 !px-2 !text-xs" onClick={copy}>{copied ? "✓ Copied" : "Copy link"}</Button>
      <Button type="button" variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => window.open(path, "_blank", "noopener")}>Open ↗</Button>
    </div>
  );
}
