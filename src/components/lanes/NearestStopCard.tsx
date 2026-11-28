"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { fmt } from "@/components/documents/money";
import { formatDistance, myPosition, nearestOf, positionIfAllowed } from "@/lib/geo";

type Stop = { contactId: number; name: string; latitude: string | null; longitude: string | null; due: string };

/**
 * The shop on my round I am standing nearest (Quikpair `LaneWidget` card 2). The position is only read without a tap
 * when the permission is already granted, then followed while the dashboard is open; otherwise a button asks for it.
 */
export function NearestStopCard({ laneId, tripId, stops, sym, canSell }: { laneId: number; tripId: number | null; stops: Stop[]; sym: string; canSell: boolean }) {
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [state, setState] = useState<"idle" | "asking" | "blocked">("idle");

  useEffect(() => {
    let watch: number | null = null;
    positionIfAllowed().then((p) => {
      if (!p) return;
      setMe(p);
      if (navigator.geolocation) watch = navigator.geolocation.watchPosition((x) => setMe({ lat: x.coords.latitude, lng: x.coords.longitude }), () => {}, { maximumAge: 10000, enableHighAccuracy: true });
    });
    return () => { if (watch != null) navigator.geolocation.clearWatch(watch); };
  }, []);

  if (!stops.length) return null;
  const n = nearestOf(me, stops);
  const near = n && n.d <= 500 ? n : null;
  const open = tripId ? `/lanes/trips/${tripId}` : `/lanes/${laneId}`;

  return (
    <div className="mb-2 rounded-md border border-line px-3 py-2 text-[13px]">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Nearest shop on my round</div>
      {!me ? (
        <div className="mt-1 flex items-center gap-2">
          <span className="flex-1 text-ink-soft">{state === "blocked" ? "Location is off for this site." : "See which shop you are at."}</span>
          <button type="button" disabled={state === "asking"} className="h-8 rounded-md border border-line bg-white px-3 font-semibold hover:bg-zebra disabled:opacity-50"
            onClick={async () => { setState("asking"); const p = await myPosition(); if (p) { setMe(p); setState("idle"); } else setState("blocked"); }}>
            {state === "asking" ? "Finding you…" : state === "blocked" ? "Try again" : "◎ Use my location"}
          </button>
        </div>
      ) : !near ? (
        <p className="mt-1 text-ink-soft">No shop of this round within 500 m{n ? ` — the closest, ${n.stop.name}, is ${formatDistance(n.d)} away` : ""}.</p>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{near.stop.name}</div>
            <div className="text-[12px] text-ink-soft">{formatDistance(near.d)} away{Number(near.stop.due) > 0.005 ? <> · <span className="font-semibold text-red-700">due {fmt(near.stop.due, sym)}</span></> : ""}</div>
          </div>
          <Link href={`${open}?focus=${near.stop.contactId}`} className="inline-flex h-8 items-center rounded-md border border-line bg-white px-3 font-semibold hover:bg-zebra">Open in round</Link>
          {canSell && <Link href={`/sales/new?contactId=${near.stop.contactId}&laneId=${laneId}${tripId ? `&tripId=${tripId}` : ""}`} className="inline-flex h-8 items-center rounded-md border border-brand-2 bg-brand px-3 font-semibold text-white hover:bg-brand-2">Sale</Link>}
        </div>
      )}
    </div>
  );
}
