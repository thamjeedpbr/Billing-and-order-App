/**
 * Road routing for the lane map, via OSRM over the OpenStreetMap network (Quikpair's `useRouteOptimize`).
 *
 * A straight line between two pins is not the journey — it crosses water and buildings — so the map asks OSRM for the
 * real road geometry. The public demo server is best-effort and rate-limited; every caller must therefore treat a
 * failure as normal and keep showing the dashed straight-line hint rather than passing it off as the drive.
 * Point `NEXT_PUBLIC_OSRM_URL` at a self-hosted OSRM to make it reliable.
 */
const OSRM = process.env.NEXT_PUBLIC_OSRM_URL || "https://router.project-osrm.org";

/** The public demo refuses very long requests, and a round beyond this is not one drive anyway. */
const MAX_POINTS = 25;

export type LatLng = [number, number];

/** Only the shape we read; OSRM sends a good deal more. */
type RouteReply = { code?: string; message?: string; routes?: Array<{ distance: number; duration: number; geometry: { coordinates: Array<[number, number]> } }> };
type TripReply = { code?: string; message?: string; waypoints?: Array<{ waypoint_index: number }> };
export type RoadRoute = { latlngs: LatLng[]; distance: number; duration: number };

type Located = { latitude: string | number | null; longitude: string | number | null };

const has = (p: Located) =>
  p.latitude != null && p.longitude != null && !Number.isNaN(Number(p.latitude)) && !Number.isNaN(Number(p.longitude));

/** OSRM wants "lng,lat" pairs separated by ";". */
const path = (stops: Located[]) => stops.map((s) => `${Number(s.longitude)},${Number(s.latitude)}`).join(";");

/**
 * The driving path through the stops **in the order given**, with its real distance and duration.
 * Returns null when there is nothing to draw or the round is too long; throws on a network / OSRM error.
 */
export async function fetchRoadRoute(stops: Located[]): Promise<RoadRoute | null> {
  const located = stops.filter(has);
  if (located.length < 2 || located.length > MAX_POINTS) return null;

  const res = await fetch(`${OSRM}/route/v1/driving/${path(located)}?overview=full&geometries=geojson`);
  const data = (await res.json()) as RouteReply;
  if (data.code !== "Ok" || !data.routes?.length) throw new Error(data.message || "No road route");

  const route = data.routes[0]!;
  return {
    // GeoJSON is [lng, lat]; Leaflet wants [lat, lng].
    latlngs: route.geometry.coordinates.map(([lng, lat]) => [lat, lng] as LatLng),
    distance: route.distance,
    duration: route.duration,
  };
}

/**
 * The best driving order for the stops — a travelling-salesman solve along real roads, not straight-line distance.
 * The first stop stays put (that is where the van sets off from) and it is not a round trip.
 * Returns the indexes of the located stops in their new order, or null when there is too little to reorder.
 */
export async function optimiseOrder(stops: Located[]): Promise<number[] | null> {
  const indexes = stops.map((s, i) => [s, i] as const).filter(([s]) => has(s));
  if (indexes.length < 3 || indexes.length > MAX_POINTS) return null;

  const res = await fetch(`${OSRM}/trip/v1/driving/${path(indexes.map(([s]) => s))}?source=first&roundtrip=false`);
  const data = (await res.json()) as TripReply;
  if (data.code !== "Ok" || !Array.isArray(data.waypoints)) throw new Error(data.message || "Could not optimise");

  // waypoints[i] is input i; `waypoint_index` is its place in the optimised trip.
  return data.waypoints
    .map((w, i) => ({ i, at: w.waypoint_index }))
    .sort((a, b) => a.at - b.at)
    .map((o) => indexes[o.i]![1]);
}

export const fmtKm = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
export const fmtMins = (sec: number) => {
  const mins = Math.round(sec / 60);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
};
