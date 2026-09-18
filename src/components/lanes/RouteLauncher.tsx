"use client";
import { useState } from "react";
import { Button, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { hasCoords, legSize, openMapsLeg, type Point } from "@/lib/geo";

export type RouteStop = Point & { contactId: number; name: string };

/**
 * Start or resume a round in Google Maps (Quikpair RouteLauncher).
 *
 * Maps only takes a handful of points per link, so a long lane is opened a leg at a time, and every leg is navigated
 * from the driver's live position rather than from a stop they may already have passed. How far the round has got is
 * per-person and per-device, so it is remembered in local storage rather than on the lane.
 */
export function RouteLauncher({ laneId, stops, label = "Open route in Maps" }: { laneId: number; stops: RouteStop[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const located = stops.filter(hasCoords);
  if (!located.length) return null;
  return (<>
    <Button type="button" variant="secondary" onClick={() => setOpen(true)}>{label}</Button>
    {open && <RouteSheet laneId={laneId} located={located} onClose={() => setOpen(false)} />}
  </>);
}

function RouteSheet({ laneId, located, onClose }: { laneId: number; located: RouteStop[]; onClose: () => void }) {
  const key = `lanes.progress.${laneId}`;
  // The sheet only mounts after a tap, so it never renders on the server and can read the browser up front.
  const [reached, setReached] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      const n = raw == null ? -1 : Number(raw);
      return Number.isInteger(n) && n < located.length ? n : -1;
    } catch { return -1; /* private mode */ }
  });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [size] = useState(() => legSize());

  const remember = (n: number) => { setReached(n); try { localStorage.setItem(key, String(n)); } catch { /* private mode */ } };

  const remaining = located.slice(reached + 1);
  const legs: RouteStop[][] = [];
  for (let i = 0; i < remaining.length; i += size) legs.push(remaining.slice(i, i + size));

  const openLeg = async (leg: RouteStop[], lastIndexInRoute: number) => {
    setBusy(true); setNote("");
    const gotPosition = await openMapsLeg(leg);
    setBusy(false);
    if (!gotPosition) setNote("Could not read your location — the leg opens from its first stop instead.");
    remember(lastIndexInRoute);
  };

  return (
    <Modal title="Start round" onClose={onClose} width="w-[460px]">
      <div className="flex flex-col gap-3 text-[13px]">
        <p className="text-ink-soft">
          {located.length} stop{located.length === 1 ? "" : "s"} on the map. Navigation always starts from where you are,
          so open one leg at a time — Google Maps only takes {size + 1} points per link.
        </p>

        <label className="flex items-center gap-2">
          <span className="whitespace-nowrap text-[12px] font-medium text-ink-soft">Reached up to</span>
          <Select value={reached} onChange={(e) => remember(Number(e.target.value))}>
            <option value={-1}>Not started</option>
            {located.map((s, i) => <option key={s.contactId} value={i}>{i + 1}. {s.name}</option>)}
          </Select>
        </label>

        {remaining.length === 0 ? (
          <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-green-700">
            Every stop on this round is done. Set &ldquo;Reached up to&rdquo; back to start it again.
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">
              {remaining.length} stop{remaining.length === 1 ? "" : "s"} left
            </div>
            {legs.map((leg, i) => {
              const lastIndex = reached + (i * size) + leg.length;
              return (
                <button
                  key={i}
                  type="button"
                  disabled={busy}
                  onClick={() => openLeg(leg, lastIndex)}
                  className="flex items-center justify-between gap-2 rounded-md border border-line bg-white px-3 py-2 text-left hover:border-brand-2 hover:bg-sel/40 disabled:opacity-50"
                >
                  <span className="min-w-0">
                    <span className="block font-semibold">Leg {i + 1}</span>
                    <span className="block truncate text-[11.5px] text-ink-soft">My location → {leg[leg.length - 1]!.name} · {leg.length} stop{leg.length === 1 ? "" : "s"}</span>
                  </span>
                  <span className="text-ink-soft">→</span>
                </button>
              );
            })}
          </div>
        )}
        {note && <p className="text-[11.5px] text-amber-700">{note}</p>}
        <div className="flex justify-end"><Button type="button" variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}
