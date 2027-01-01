/** Latitude then longitude, in degrees (WGS 84). */
export type LatLon = readonly [lat: number, lon: number];

const EARTH_RADIUS_KM = 6371;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Kilometres between two points as the crow flies, not by road (haversine). */
export function distanceKm([latA, lonA]: LatLon, [latB, lonB]: LatLon): number {
  const h =
    Math.sin(rad(latB - latA) / 2) ** 2 +
    Math.cos(rad(latA)) * Math.cos(rad(latB)) * Math.sin(rad(lonB - lonA) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
