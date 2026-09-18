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
