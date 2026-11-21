/**
 * docs/27 — a banner as the Banners screen shows it, and what the shop shows today. Kept out of the "use client"
 * component file: the page calls bannerState on the server, and a server component can't call a client module's function.
 */

export type BannerView = {
  id: number; imageUrl: string; title: string | null; subtitle: string | null; linkType: "none" | "category" | "product" | "url"; linkRef: string | null;
  startsOn: string | null; endsOn: string | null; sortOrder: number; isActive: boolean;
};

/** What the shop shows today: Live, Starts …, Ended or Off. */
export function bannerState(b: BannerView, today: string, day: (d: string) => string = (d) => d): { label: string; tone: "blue" | "neutral" | "green"; live: boolean } {
  if (!b.isActive) return { label: "Off", tone: "neutral", live: false };
  if (b.endsOn && b.endsOn < today) return { label: "Ended", tone: "neutral", live: false };
  if (b.startsOn && b.startsOn > today) return { label: `Starts ${day(b.startsOn)}`, tone: "green", live: false };
  return { label: "Live", tone: "blue", live: true };
}
