"use client";
import { useEffect, useRef, useState } from "react";
import type * as L from "leaflet";
import { Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { mapsViewUrl, myPosition, parseLatLng } from "@/lib/geo";

export type LatLngValue = { lat: number; lng: number } | null;

type Place = { label: string; lat: number; lng: number };

const PIN = (color: string) =>
  `<div style="background:${color};width:30px;height:30px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45)"></div>`;

/**
 * Put a shop on the map (Quikpair `LocationPicker.vue`): tap the map or drag the pin, search a place, use where the
 * phone is, or paste a Google Maps link / "lat, lng". The value is only a pair or nothing — never half a point.
 *
 * Place search is OpenStreetMap's Nominatim, asked once per search (Enter or the button), never per keystroke: its
 * usage policy forbids autocomplete. Leaflet is imported inside the effect so it never reaches the server bundle.
 */
export function LocationPicker({ value, onChange, height = 260, near = null }: { value: LatLngValue; onChange: (v: LatLngValue) => void; height?: number;
  /** where to open when there is no pin yet — a neighbouring stop, so the rep is not handed the whole country */
  near?: LatLngValue }) {
  const el = useRef<HTMLDivElement | null>(null);
  const map = useRef<L.Map | null>(null);
  const pin = useRef<L.Marker | null>(null);
  const lf = useRef<typeof L | null>(null);
  const changeRef = useRef(onChange);
  useEffect(() => { changeRef.current = onChange; });
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [busy, setBusy] = useState<"" | "search" | "locate">("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let dead = false;
    (async () => {
      const mod = await import("leaflet");
      await import("leaflet/dist/leaflet.css");
      if (dead || !el.current || map.current) return;
      const Lf = (mod.default ?? mod) as typeof L;
      lf.current = Lf;
      const m = Lf.map(el.current, { scrollWheelZoom: false, tapTolerance: 20 } as L.MapOptions).setView(value ? [value.lat, value.lng] : near ? [near.lat, near.lng] : [20.5937, 78.9629], value ? 17 : near ? 15 : 5);
      Lf.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap contributors", maxZoom: 19 }).addTo(m);
      // A tap anywhere moves the pin there: on a phone that is easier than dragging a small marker.
      m.on("click", (e: L.LeafletMouseEvent) => changeRef.current({ lat: round(e.latlng.lat), lng: round(e.latlng.lng) }));
      map.current = m;
      setReady(true);
      // Inside a sheet the box is still animating in when Leaflet first measures it.
      setTimeout(() => m.invalidateSize(), 220);
    })();
    return () => { dead = true; map.current?.remove(); map.current = null; pin.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the map is built once; `value` is followed below
  }, []);

  // Follow the value: draw, move or remove the pin.
  useEffect(() => {
    const Lf = lf.current, m = map.current;
    if (!ready || !Lf || !m) return;
    if (!value) { pin.current?.remove(); pin.current = null; return; }
    const at: [number, number] = [value.lat, value.lng];
    if (!pin.current) {
      pin.current = Lf.marker(at, { draggable: true, autoPan: true, icon: Lf.divIcon({ className: "", html: PIN("#2563eb"), iconSize: [30, 30], iconAnchor: [15, 30] }) })
        .on("dragend", () => { const p = pin.current!.getLatLng(); changeRef.current({ lat: round(p.lat), lng: round(p.lng) }); })
        .addTo(m);
    } else pin.current.setLatLng(at);
    if (!m.getBounds().pad(-0.15).contains(at)) m.setView(at, Math.max(m.getZoom(), 16));
  }, [ready, value]);

  const goTo = (p: { lat: number; lng: number }, zoom = 17) => {
    changeRef.current({ lat: round(p.lat), lng: round(p.lng) });
    map.current?.setView([p.lat, p.lng], zoom);
  };

  const locateMe = async () => {
    setBusy("locate"); setProblem("");
    const p = await myPosition();
    setBusy("");
    if (p) goTo(p, 18); else setProblem("Could not read your location — check that location is on for this site.");
  };

  const search = async () => {
    const q = query.trim();
    setProblem(""); setPlaces(null);
    if (!q) return;
    // A pasted pair or map link is a point already: no need to ask anyone.
    const pasted = parseLatLng(q);
    if (pasted) { goTo(pasted); return; }
    if (/maps\.app\.goo\.gl|goo\.gl\/maps/.test(q)) { setProblem("Short Google links hide the point. Open the link, then copy the full address from the browser, or long-press the place and copy its numbers."); return; }
    if (q.length < 3) { setProblem("Type at least 3 letters to search."); return; }
    setBusy("search");
    try {
      const c = map.current?.getCenter();
      const near = c && map.current!.getZoom() >= 9 ? `&viewbox=${c.lng - 0.5},${c.lat + 0.5},${c.lng + 0.5},${c.lat - 0.5}` : "";
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(q)}${near}`, { headers: { Accept: "application/json" } });
      const rows = (await r.json()) as Array<{ display_name: string; lat: string; lon: string }>;
      const list = rows.map((x) => ({ label: x.display_name, lat: Number(x.lat), lng: Number(x.lon) }));
      setPlaces(list);
      if (!list.length) setProblem("No place found by that name. Try a nearby landmark, or tap the map.");
      if (list.length === 1) { goTo(list[0]!); setPlaces(null); }
    } catch {
      setProblem("Place search is not reachable right now. Tap the map or use where you are.");
    } finally { setBusy(""); }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-1.5">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }}
          placeholder="Search a place, or paste a map link / lat, lng"
          enterKeyHint="search"
          aria-label="Search a place"
        />
        <Button type="button" variant="secondary" onClick={() => void search()} disabled={busy === "search"}>{busy === "search" ? "…" : "Find"}</Button>
      </div>

      {places && places.length > 1 && (
        <ul className="max-h-40 overflow-auto rounded-md border border-line bg-white text-[12.5px]">
          {places.map((p, i) => (
            <li key={i}><button type="button" className="w-full px-3 py-2 text-left hover:bg-sel" onClick={() => { goTo(p); setPlaces(null); }}>{p.label}</button></li>
          ))}
        </ul>
      )}

      <div className="relative isolate">
        <div ref={el} className="relative z-0 w-full overflow-hidden rounded-md border border-line bg-zebra" style={{ height }} />
        {!value && ready && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-[400] mx-auto w-fit rounded-md border border-line bg-white/95 px-2 py-1 text-[11.5px] font-semibold text-ink-soft shadow-sm">Tap the map to drop the pin</div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="secondary" onClick={() => void locateMe()} disabled={busy === "locate"}>{busy === "locate" ? "Finding you…" : "◎ Use where I am"}</Button>
        {value && <a href={mapsViewUrl({ latitude: String(value.lat), longitude: String(value.lng) })} target="_blank" rel="noopener noreferrer" className="inline-flex h-[30px] items-center rounded-md border border-line bg-white px-3 text-[13px] font-semibold hover:bg-zebra">Look in Google Maps</a>}
        <span className="flex-1" />
        {value && <Button type="button" variant="ghost" onClick={() => onChange(null)}>Clear pin</Button>}
      </div>
      {problem && <p className="text-[12px] text-accent-2">{problem}</p>}

      <div className="grid grid-cols-2 gap-2">
        <Field label="Latitude"><Input inputMode="decimal" value={value ? String(value.lat) : ""} onChange={(e) => setPair(e.target.value, value?.lng, true)} /></Field>
        <Field label="Longitude"><Input inputMode="decimal" value={value ? String(value.lng) : ""} onChange={(e) => setPair(value?.lat, e.target.value, false)} /></Field>
      </div>
    </div>
  );

  function setPair(lat: string | number | undefined, lng: string | number | undefined, typingLat: boolean) {
    const a = Number(lat), b = Number(lng);
    // While one half is typed the other may still be empty; start it at 0 rather than throwing the keystroke away.
    if (lat === "" && lng === "") return onChange(null);
    if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180) onChange({ lat: a, lng: b });
    else if (typingLat && Number.isFinite(a)) onChange({ lat: a, lng: Number.isFinite(b) ? b : 0 });
    else if (!typingLat && Number.isFinite(b)) onChange({ lat: Number.isFinite(a) ? a : 0, lng: b });
  }
}

const round = (n: number) => Math.round(n * 1e7) / 1e7;

/**
 * A sheet around the picker, for the stop menus: shows the current pin and saves on "Save pin". `onSave` returns an
 * error message or nothing.
 */
export function LocationSheet({ title, initial, near = null, note, onSave, onClose }: {
  title: string;
  initial: LatLngValue;
  near?: LatLngValue;
  note?: React.ReactNode;
  onSave: (v: LatLngValue) => Promise<string | null>;
  onClose: () => void;
}) {
  const [v, setV] = useState<LatLngValue>(initial);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  return (
    <Modal title={title} onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-2">
        {note && <p className="text-[12.5px] text-ink-soft">{note}</p>}
        <LocationPicker value={v} onChange={setV} near={near} />
        {err && <p className="text-[12.5px] text-red-700">{err}</p>}
        <div className="sticky bottom-0 -mx-4 flex justify-end gap-1.5 border-t border-line-soft bg-white px-4 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={saving} onClick={async () => { setSaving(true); setErr(""); const e = await onSave(v); setSaving(false); if (e) setErr(e); }}>{saving ? "Saving…" : v ? "Save pin" : "Save without a pin"}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Location inside a form: hidden `<prefix>.latitude/longitude` inputs, a one-line summary and a sheet to change it. */
export function LocationField({ prefix, initial }: { prefix: string; initial: LatLngValue }) {
  const [v, setV] = useState<LatLngValue>(initial);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <input type="hidden" name={`${prefix}.latitude`} value={v ? String(v.lat) : ""} />
      <input type="hidden" name={`${prefix}.longitude`} value={v ? String(v.lng) : ""} />
      <span className="text-[13.5px] font-medium text-ink-soft">Map location</span>
      <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-white px-3 py-2 text-[13px]">
        {v
          ? <><span className="text-accent">📍 Pinned</span><span className="font-mono text-[11.5px] text-ink-soft">{v.lat.toFixed(5)}, {v.lng.toFixed(5)}</span></>
          : <span className="text-ink-soft">No pin yet — routes and &ldquo;near me&rdquo; need one</span>}
        <span className="flex-1" />
        {v && <a href={mapsViewUrl({ latitude: String(v.lat), longitude: String(v.lng) })} target="_blank" rel="noopener noreferrer" className="text-[12.5px] font-semibold text-brand hover:underline">Look</a>}
        <Button type="button" variant="secondary" onClick={() => setOpen(true)}>{v ? "Change" : "Set on map"}</Button>
      </div>
      {open && (
        <Modal title="Map location" onClose={() => setOpen(false)} width="w-[560px]">
          <PickInline initial={v} onDone={(nv) => { setV(nv); setOpen(false); }} onCancel={() => setOpen(false)} />
        </Modal>
      )}
    </div>
  );
}

function PickInline({ initial, onDone, onCancel }: { initial: LatLngValue; onDone: (v: LatLngValue) => void; onCancel: () => void }) {
  const [v, setV] = useState<LatLngValue>(initial);
  return (
    <div className="flex flex-col gap-2">
      <LocationPicker value={v} onChange={setV} />
      <div className="sticky bottom-0 -mx-4 flex justify-end gap-1.5 border-t border-line-soft bg-white px-4 pt-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="button" onClick={() => onDone(v)}>Use this pin</Button>
      </div>
    </div>
  );
}
