"use client";
import { useEffect, useRef, useState } from "react";
import type * as L from "leaflet";
import { fetchRoadRoute, fmtKm, fmtMins } from "@/lib/osrm";
import { myPosition } from "@/lib/geo";

export type MapStop = { contactId: number; name: string; latitude: string | null; longitude: string | null };

const located = (s: MapStop) =>
  s.latitude != null && s.longitude != null && !Number.isNaN(Number(s.latitude)) && !Number.isNaN(Number(s.longitude));

/**
 * The round on a map (Quikpair `LaneMap.vue`): numbered pins in visit order, a dashed straight line as a hint, and
 * the real road route drawn over it once OSRM answers — with what the drive actually costs.
 *
 * Leaflet touches `window` at import time, so it is pulled in dynamically inside the effect: it never reaches the
 * server bundle, and the Worker never pays for it. Pins are `divIcon`s, so there are no marker image assets to
 * resolve either. If the roads cannot be reached the dashed line stays and the badge says so — a straight line is
 * never passed off as the journey.
 */
export function LaneMap({ stops, height = 320, activeId, onPickStop }: {
  stops: MapStop[];
  height?: number;
  /** Stop highlighted in the list, so the pair stay in sync. */
  activeId?: number | null;
  onPickStop?: (contactId: number) => void;
}) {
  const el = useRef<HTMLDivElement | null>(null);
  const map = useRef<L.Map | null>(null);
  const pins = useRef<L.LayerGroup | null>(null);
  const road = useRef<L.Polyline | null>(null);
  const me = useRef<L.Marker | null>(null);
  const leaflet = useRef<typeof L | null>(null);
  // Guards a slow OSRM answer for an order the user has already changed.
  const routeToken = useRef(0);

  // The road result is keyed by the stop signature: a new order simply has no result yet (= routing),
  // so nothing needs resetting when the stops change.
  const [roadInfo, setRoadInfo] = useState<{ sig: string; summary: string; failed: boolean } | null>(null);
  const [full, setFull] = useState(false);
  const [locating, setLocating] = useState(false);
  const [ready, setReady] = useState(false);

  const points = stops.filter(located);
  // Only the coordinates and their order decide the road route: highlighting a pin must not ask OSRM again.
  const signature = points.map((s) => `${Number(s.latitude).toFixed(6)},${Number(s.longitude).toFixed(6)}`).join("|");
  const current = roadInfo?.sig === signature ? roadInfo : null;
  const summary = current?.summary ?? "";
  const roadFailed = current?.failed ?? false;
  const routing = ready && points.length > 1 && !current;

  // ---- create the map once ----
  useEffect(() => {
    let dead = false;
    (async () => {
      const mod = await import("leaflet");
      await import("leaflet/dist/leaflet.css");
      if (dead || !el.current || map.current) return;
      const Lf = (mod.default ?? mod) as typeof L;
      leaflet.current = Lf;
      map.current = Lf.map(el.current, { scrollWheelZoom: false }).setView([20.5937, 78.9629], 5);
      Lf.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "© OpenStreetMap contributors",
        maxZoom: 19,
      }).addTo(map.current);
      setReady(true);
    })();
    return () => {
      dead = true;
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // ---- pins + dashed hint, redrawn when the stops or the highlight change ----
  useEffect(() => {
    const Lf = leaflet.current, m = map.current;
    if (!ready || !Lf || !m) return;

    pins.current?.remove();
    const group = Lf.layerGroup().addTo(m);
    pins.current = group;

    const latlngs: Array<[number, number]> = [];
    points.forEach((s, i) => {
      const at: [number, number] = [Number(s.latitude), Number(s.longitude)];
      latlngs.push(at);
      const active = activeId != null && s.contactId === activeId;
      const size = active ? 32 : 26;
      Lf.marker(at, {
        zIndexOffset: active ? 1000 : 0,
        icon: Lf.divIcon({
          className: "",
          html: `<div style="background:${active ? "#0f172a" : "#2563eb"};color:#fff;width:${size}px;height:${size}px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:${active ? "0 0 0 4px rgba(15,23,42,.22)," : ""}0 1px 4px rgba(0,0,0,.4)"><span style="transform:rotate(45deg);font-size:${active ? 13 : 11}px;font-weight:700">${i + 1}</span></div>`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size],
        }),
      })
        .bindTooltip(`${i + 1}. ${s.name}`, { direction: "top" })
        .on("click", () => onPickStop?.(s.contactId))
        .addTo(group);
    });

    // The crow's path, drawn as a hint until the road geometry lands.
    if (latlngs.length > 1) Lf.polyline(latlngs, { color: "#94a3b8", weight: 2, opacity: 0.55, dashArray: "6 6" }).addTo(group);

    // The pane is often still being laid out on first paint, so frame again once the browser has settled.
    const frame = () => {
      if (!map.current || !latlngs.length) return;
      map.current.invalidateSize();
      if (latlngs.length === 1) map.current.setView(latlngs[0]!, 15);
      else map.current.fitBounds(Lf.latLngBounds(latlngs).pad(0.2));
    };
    frame();
    const raf = requestAnimationFrame(frame);
    const t = setTimeout(frame, 200);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, signature, activeId, stops.length]);

  // ---- the real road route ----
  useEffect(() => {
    if (!ready) return;
    const token = ++routeToken.current;
    road.current?.remove();
    road.current = null;
    if (points.length < 2) return;

    const failed = () => setRoadInfo({ sig: signature, summary: "", failed: true });
    fetchRoadRoute(points)
      .then((route) => {
        const Lf = leaflet.current, m = map.current;
        // The order changed while we waited — this answer is stale.
        if (token !== routeToken.current || !Lf || !m) return;
        if (!route || route.latlngs.length < 2) { failed(); return; }
        road.current = Lf.polyline(route.latlngs, { color: "#2563eb", weight: 5, opacity: 0.85, lineJoin: "round", lineCap: "round" }).addTo(m);
        setRoadInfo({ sig: signature, summary: `${fmtKm(route.distance)} · ${fmtMins(route.duration)} driving`, failed: false });
      })
      .catch(() => { if (token === routeToken.current) failed(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, signature]);

  // Filling the screen changes the pane size, so Leaflet has to be re-measured and the route re-framed.
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => {
      const Lf = leaflet.current, m = map.current;
      if (!Lf || !m || !points.length) return;
      m.invalidateSize();
      const latlngs = points.map((s) => [Number(s.latitude), Number(s.longitude)] as [number, number]);
      if (latlngs.length === 1) m.setView(latlngs[0]!, 15); else m.fitBounds(Lf.latLngBounds(latlngs).pad(0.2));
    }, 80);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, ready]);

  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setFull(false); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [full]);

  const locate = async () => {
    setLocating(true);
    const pos = await myPosition();
    setLocating(false);
    const Lf = leaflet.current, m = map.current;
    if (!pos || !Lf || !m) return;
    me.current?.remove();
    // A filled dot, never a numbered pin — "me" must not read as another stop.
    me.current = Lf.marker([pos.lat, pos.lng], {
      zIndexOffset: 2000,
      icon: Lf.divIcon({ className: "", html: `<div style="width:20px;height:20px;border-radius:50%;background:#16a34a;border:3px solid #fff;box-shadow:0 0 0 4px rgba(22,163,74,.22),0 1px 4px rgba(0,0,0,.4)"></div>`, iconSize: [20, 20], iconAnchor: [10, 10] }),
    }).bindTooltip("You are here", { direction: "top" }).addTo(m);
    m.setView([pos.lat, pos.lng], Math.max(m.getZoom(), 14), { animate: true });
  };

  if (!points.length) return null;

  const badge = "absolute top-2 left-2 z-[400] rounded-md border px-2 py-1 text-[11.5px] font-semibold shadow-sm pointer-events-none";
  const ctrl = "absolute z-[400] flex h-8 w-8 items-center justify-center rounded-md border border-line bg-white/95 text-ink-soft shadow-sm hover:text-brand-2";

  // `isolate`: the badges and buttons (z-400, above Leaflet's panes) must stay inside the map, not float over sheets.
  return (
    <div className={full ? "fixed inset-0 z-[1500] isolate bg-white p-2" : "relative isolate w-full"} style={full ? undefined : { height }}>
      <div ref={el} className="relative z-0 h-full w-full overflow-hidden rounded-md border border-line bg-zebra" />

      {(routing || summary) && (
        <div className={`${badge} border-line bg-white/95 text-ink`}>{routing ? "Finding the road route…" : summary}</div>
      )}
      {roadFailed && !routing && (
        <div className={`${badge} border-[#c9d9f8] bg-brand-soft text-accent-2`}>Straight-line preview — road route unavailable</div>
      )}

      <button type="button" onClick={() => setFull(!full)} className={`${ctrl} right-2 top-2`} title={full ? "Exit full screen (Esc)" : "Full screen"}>
        {full ? "⤡" : "⤢"}
      </button>
      <button type="button" onClick={locate} disabled={locating} className={`${ctrl} bottom-3 right-3 disabled:opacity-50`} title="Show where I am">
        {locating ? "…" : "◎"}
      </button>
      {full && (
        <button type="button" onClick={() => setFull(false)} className="absolute left-2 top-12 z-[400] inline-flex h-8 items-center rounded-md border border-line bg-white/95 px-3 text-[13px] font-semibold shadow-sm hover:text-brand-2">
          ← Back
        </button>
      )}
    </div>
  );
}
