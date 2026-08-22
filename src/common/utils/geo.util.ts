/**
 * The two pure geo functions discovery needs. No PostGIS, no dependency —
 * see `ProviderRepository.searchApproved` for why a bounding box plus a
 * haversine is the right shape at the radius a person actually searches.
 */

/** Mean Earth radius, kilometres. The value Postgres's expression uses too. */
export const EARTH_RADIUS_KM = 6371;

/**
 * One degree of arc, in kilometres, DERIVED from the same sphere the
 * haversine below measures on rather than quoted from a table.
 *
 * This was `111.32` — which is the equatorial LONGITUDE degree on the WGS-84
 * ellipsoid, not the meridian degree, and not consistent with the R = 6371 km
 * sphere `haversineKm` uses. Being 0.1% too large made the bounding box very
 * slightly too NARROW, so a provider sitting within a hair of the radius
 * boundary was excluded by the prefilter before the exact distance check ever
 * saw them. Small, silent, and exactly the wrong direction to be wrong in for
 * a filter that is supposed to be permissive.
 */
const KM_PER_DEGREE = (EARTH_RADIUS_KM * Math.PI) / 180;

/**
 * The box is expanded by one part in 10^9 beyond the exact figure.
 *
 * A prefilter has an asymmetric cost of error: too wide admits a few extra
 * candidate rows that the exact haversine then rejects, while too narrow
 * drops real results with nothing to indicate it happened. At the exact
 * boundary the two calculations are within floating-point noise of each
 * other, so the tie is broken outward on purpose.
 */
const BOX_EPSILON = 1 + 1e-9;

/**
 * The smallest lat/lng rectangle containing every point within `radiusKm` of
 * the origin — the cheap prefilter that runs on a plain btree index before
 * the exact haversine narrows it to a circle.
 *
 * ── THE PART THAT IS EASY TO GET WRONG ────────────────────────────────────
 *
 * A degree of LONGITUDE is not a fixed distance: it is ~111 km at the equator
 * and shrinks to zero at the poles, by cos(latitude). Using a constant
 * km-per-degree for both axes — the obvious version of this function —
 * produces a box that is too NARROW everywhere off the equator, silently
 * dropping providers that are inside the requested radius. At Tehran's ~35.7°
 * the error is 19%: roughly one in five results, missing, with nothing to
 * indicate it.
 *
 * ── AND THE PART THAT LOOKS WRONG AND IS NOT ──────────────────────────────
 *
 * The bounds are CLAMPED rather than wrapped. A search near the poles or
 * across the antimeridian would need a wrapped box (or two boxes), and this
 * returns a clipped one instead. That is a deliberate limit, not an
 * oversight: Iran spans neither, this is the only caller, and a wrap-aware
 * implementation is untestable against any input the product will ever see.
 * The limitation is recorded here rather than discovered later.
 */
export function boundingBox(
  lat: number,
  lng: number,
  radiusKm: number,
): { minLat: number; maxLat: number; minLng: number; maxLng: number } {
  const latDelta = (radiusKm / KM_PER_DEGREE) * BOX_EPSILON;

  // cos() of a latitude approaching ±90° tends to zero, and dividing by it
  // tends to infinity. Floored so a polar search yields the whole longitude
  // range rather than NaN.
  const cosLat = Math.max(Math.cos(toRadians(lat)), 1e-6);
  const lngDelta = (radiusKm / (KM_PER_DEGREE * cosLat)) * BOX_EPSILON;

  return {
    minLat: Math.max(lat - latDelta, -90),
    maxLat: Math.min(lat + latDelta, 90),
    minLng: Math.max(lng - lngDelta, -180),
    maxLng: Math.min(lng + lngDelta, 180),
  };
}

/**
 * Great-circle distance in kilometres.
 *
 * The cosine argument is clamped into [-1, 1] before `acos`: for two
 * identical points floating point can produce 1.0000000000000002, and
 * `Math.acos` of that is NaN. One provider standing exactly at the search
 * origin would otherwise return NaN as their distance — which serialises to
 * `null` and reads as "location unknown" for the single closest result.
 * The SQL expression clamps identically, with LEAST/GREATEST.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const cosine =
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.cos(toRadians(lng2) - toRadians(lng1)) +
    Math.sin(toRadians(lat1)) * Math.sin(toRadians(lat2));

  return EARTH_RADIUS_KM * Math.acos(Math.min(1, Math.max(-1, cosine)));
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
