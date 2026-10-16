"use client";
import { useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";

/**
 * Copy / Open / QR for a display screen link. `path` is app-relative (a signed `/queue/…?k=` or `/kds/…`); `origin` is
 * the address other screens use (on a desktop hub its Wi-Fi address, not 127.0.0.1); `qr` its QR code (SVG).
 */
export function ScreenLinkButtons({ path, what, origin, qr }: { path: string; what: string; origin?: string; qr?: string }) {
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const url = `${origin ?? window.location.origin}${path}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); } catch { toast("Could not copy — use Open and copy from the address bar"); return; }
    setCopied(true); toast(`${what} link copied`);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="relative flex shrink-0 gap-1">
      <Button type="button" variant="secondary" className="!h-7 !px-2 !text-xs" onClick={copy}>{copied ? "✓ Copied" : "Copy link"}</Button>
      {qr && <Button type="button" variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => setShowQr((v) => !v)}>QR</Button>}
      <Button type="button" variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => window.open(path, "_blank", "noopener")}>Open ↗</Button>
      {showQr && qr && (
        <div className="absolute right-0 top-8 z-20 w-56 rounded-md border border-line bg-white p-2 text-center shadow-lg">
          {/* the SVG comes from the qrcode library on our server */}
          <div className="mx-auto w-48" dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="mt-1 break-all text-[10.5px] text-ink-soft">{url}</div>
          <div className="text-[11px]">Scan with the TV / tablet camera</div>
        </div>
      )}
    </div>
  );
}
