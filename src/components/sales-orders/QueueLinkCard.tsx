"use client";
import { useState } from "react";
import { Button, Card } from "@/components/ui";
import { toast } from "@/components/ui/toast";

/**
 * Card showing the public token-queue display link for each location.
 * Renders a "Copy link" button and an "Open" button per location.
 */
/** `path` is the signed display link (`/queue/{id}?k=…`) built on the server. */
/** `origin`: the address the TVs use (a desktop hub: its Wi-Fi address, not 127.0.0.1). */
export function QueueLinkCard({ locations, origin }: { locations: Array<{ id: number; name: string; path: string }>; origin?: string }) {
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const copyLink = async (locId: number, path: string) => {
    const url = `${origin ?? window.location.origin}${path}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(locId);
    toast("Queue display link copied");
    setTimeout(() => setCopiedId((prev) => (prev === locId ? null : prev)), 2000);
  };

  if (locations.length === 0) return null;

  return (
    <Card>
      <h2>Public Order Status Display</h2>
      <p className="mb-3 text-[12px] text-ink-soft">
        Open these on a TV or tablet — customers see token numbers only, no login needed. Anyone with the link can view it, so share it only with your screens.
      </p>
      <div className="divide-y divide-line-soft rounded-md border border-line">
        {locations.map((loc) => (
          <div key={loc.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-ink truncate">{loc.name}</div>
              <div className="text-[11px] text-ink-soft font-mono truncate">/queue/{loc.id}</div>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button
                type="button"
                variant="secondary"
                className="!h-7 !px-2 !text-xs"
                onClick={() => copyLink(loc.id, loc.path)}
              >
                {copiedId === loc.id ? "✓ Copied" : "Copy link"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="!h-7 !px-2 !text-xs"
                onClick={() => window.open(loc.path, "_blank", "noopener")}
              >
                Open ↗
              </Button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
