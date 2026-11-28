/** Geo helpers shared by the lane and trip screens (modules/lanes-field-sales.md). */

export type Point = { latitude: string | null; longitude: string | null };

export const hasCoords = (p: Point | null | undefined) =>
  !!p && p.latitude != null && p.longitude != null && !Number.isNaN(Number(p.latitude)) && !Number.isNaN(Number(p.longitude));

/** Great-circle distance in metres. Good enough to say "that shop is 80 m away"; it is not a driving distance. */
export function haversine(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371000, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export const distanceTo = (me: { lat: number; lng: number } | null, p: Point) =>
  me && hasCoords(p) ? haversine(me.lat, me.lng, Number(p.latitude), Number(p.longitude)) : null;

export const formatDistance = (m: number | null) =>
  m == null ? "" : m < 950 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`;

/** Current position, or null when it cannot be read. Never rejects — a round must not stall on a denied prompt. */
export const myPosition = (): Promise<{ lat: number; lng: number } | null> =>
  new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  });

/**
 * Only reuse a permission the rep already granted. A cold prompt on every page load is what gets location
 * permanently blocked for the site, and then nothing on the round works.
 */
export async function positionIfAllowed() {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) return null;
  try {
    const st = await navigator.permissions.query({ name: "geolocation" as PermissionName });
    return st.state === "granted" ? myPosition() : null;
  } catch {
    return null;
  }
}

/** Google Maps takes ~10 points per link on desktop and ~5 on a phone; one slot goes to the driver's own position. */
export const legSize = () => (typeof window !== "undefined" && window.innerWidth < 768 ? 5 : 10) - 1;

/**
 * Open a leg in Google Maps, navigating from where the driver actually is — not from a stop they may already have
 * passed. Returns false when the position could not be read (the link still opens, from its first stop).
 */
export async function openMapsLeg(stops: Point[]) {
  const me = await myPosition();
  const path = stops.filter(hasCoords).map((p) => `${Number(p.latitude)},${Number(p.longitude)}`);
  if (!path.length) return false;
  const full = me ? [`${me.lat},${me.lng}`, ...path] : path;
  window.open(`https://www.google.com/maps/dir/${full.join("/")}`, "_blank", "noopener");
  return me != null;
}

const inRange = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/**
 * A pin from whatever the user pasted: "10.0159, 76.3419", or a Google Maps / OpenStreetMap link (`@lat,lng,17z`,
 * `?q=lat,lng`, `!3dlat!4dlng`, `ll=`, `mlat=…&mlon=…`). Short `maps.app.goo.gl` links hide the point behind a redirect
 * the browser cannot follow, so they return null — the picker says to open the link and copy the full one.
 */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const t = decodeURIComponent(text.trim());
  if (!t) return null;
  const pair = (a: string | undefined, b: string | undefined) => {
    const lat = Number(a), lng = Number(b);
    return a != null && b != null && inRange(lat, lng) ? { lat, lng } : null;
  };
  const N = "(-?\\d{1,3}(?:\\.\\d+)?)";
  // The place's own point beats the camera position (`@`), which is only where the map was looking.
  const patterns = [
    new RegExp(`!3d${N}!4d${N}`),
    new RegExp(`[?&](?:q|query|destination|ll|daddr)=(?:loc:)?${N}\\s*,\\s*${N}`),
    new RegExp(`mlat=${N}&mlon=${N}`),
    new RegExp(`@${N},${N}`),
    new RegExp(`^${N}\\s*[,\\s]\\s*${N}$`),
  ];
  for (const re of patterns) {
    const m = t.match(re);
    const p = m && pair(m[1], m[2]);
    if (p) return p;
  }
  return null;
}

/** "Look on the map": the point itself in Google Maps (the app on a phone), not a route to it. */
export const mapsViewUrl = (p: Point) => `https://www.google.com/maps/search/?api=1&query=${Number(p.latitude)},${Number(p.longitude)}`;

/** Turn-by-turn to one point, from wherever the phone is. */
export const mapsNavigateUrl = (p: Point) => `https://www.google.com/maps/dir/?api=1&destination=${Number(p.latitude)},${Number(p.longitude)}&travelmode=driving`;

/** The closest of `stops` to `me` (any distance), or null when nothing is located. */
export function nearestOf<T extends Point>(me: { lat: number; lng: number } | null, stops: T[]): { stop: T; index: number; d: number } | null {
  let best: { stop: T; index: number; d: number } | null = null;
  stops.forEach((s, index) => {
    const d = distanceTo(me, s);
    if (d != null && (!best || d < best.d)) best = { stop: s, index, d };
  });
  return best;
}

/** The first located point of a list, as a plain pair — where a map opens for a shop that has no pin yet. */
export function firstPinned(points: Point[]): { lat: number; lng: number } | null {
  const p = points.find(hasCoords);
  return p ? { lat: Number(p.latitude), lng: Number(p.longitude) } : null;
}
