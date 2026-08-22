import { boundingBox, haversineKm, EARTH_RADIUS_KM } from './geo.util';

// Real Tehran neighbourhood centroids — the same values the mock seed uses,
// so these assertions describe distances someone can sanity-check on a map.
const VANAK = { lat: 35.757, lng: 51.41 };
const TAJRISH = { lat: 35.799, lng: 51.427 };
const NARMAK = { lat: 35.742, lng: 51.503 };

describe('haversineKm', () => {
  it('is zero for a point against itself, not NaN', () => {
    // The whole reason the cosine is clamped. Floating point can produce
    // 1.0000000000000002 for identical points, and Math.acos of that is NaN —
    // which would serialise as null and render as "location unknown" for the
    // single closest result on the page.
    expect(haversineKm(VANAK.lat, VANAK.lng, VANAK.lat, VANAK.lng)).toBe(0);
  });

  it('measures a short city hop within a few hundred metres of the truth', () => {
    // Vanak → Tajrish is a little under 5 km on the ground.
    const km = haversineKm(VANAK.lat, VANAK.lng, TAJRISH.lat, TAJRISH.lng);
    expect(km).toBeGreaterThan(4.5);
    expect(km).toBeLessThan(5.5);
  });

  it('is symmetric', () => {
    expect(haversineKm(VANAK.lat, VANAK.lng, NARMAK.lat, NARMAK.lng)).toBeCloseTo(
      haversineKm(NARMAK.lat, NARMAK.lng, VANAK.lat, VANAK.lng),
      9,
    );
  });

  it('measures a quarter of the way round the globe across a pole', () => {
    // A known closed form: equator to pole is a quarter meridian.
    expect(haversineKm(0, 0, 90, 0)).toBeCloseTo(
      (Math.PI / 2) * EARTH_RADIUS_KM,
      6,
    );
  });

  it('measures antipodes as half the circumference', () => {
    expect(haversineKm(0, 0, 0, 180)).toBeCloseTo(Math.PI * EARTH_RADIUS_KM, 6);
  });
});

describe('boundingBox', () => {
  it('contains every point inside the radius', () => {
    // The property that actually matters: the box is a PREFILTER, so a point
    // the haversine would accept must never be excluded by the box. A box
    // that is too narrow drops real results silently.
    const radiusKm = 10;
    const box = boundingBox(VANAK.lat, VANAK.lng, radiusKm);

    for (let bearing = 0; bearing < 360; bearing += 5) {
      const angular = radiusKm / EARTH_RADIUS_KM;
      const lat1 = (VANAK.lat * Math.PI) / 180;
      const lng1 = (VANAK.lng * Math.PI) / 180;
      const theta = (bearing * Math.PI) / 180;

      const lat2 = Math.asin(
        Math.sin(lat1) * Math.cos(angular) +
          Math.cos(lat1) * Math.sin(angular) * Math.cos(theta),
      );
      const lng2 =
        lng1 +
        Math.atan2(
          Math.sin(theta) * Math.sin(angular) * Math.cos(lat1),
          Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
        );

      const lat = (lat2 * 180) / Math.PI;
      const lng = (lng2 * 180) / Math.PI;

      expect(lat).toBeGreaterThanOrEqual(box.minLat);
      expect(lat).toBeLessThanOrEqual(box.maxLat);
      expect(lng).toBeGreaterThanOrEqual(box.minLng);
      expect(lng).toBeLessThanOrEqual(box.maxLng);
    }
  });

  it('widens longitude with latitude, because a degree of longitude shrinks', () => {
    // The bug this function exists to prevent: using a constant
    // km-per-degree on both axes. At Tehran's latitude that box is ~19% too
    // narrow — roughly one result in five, missing, with nothing to show it.
    const equator = boundingBox(0, 51.4, 10);
    const tehran = boundingBox(35.7, 51.4, 10);
    const arctic = boundingBox(70, 51.4, 10);

    const width = (b: { minLng: number; maxLng: number }) =>
      b.maxLng - b.minLng;

    expect(width(tehran)).toBeGreaterThan(width(equator));
    expect(width(arctic)).toBeGreaterThan(width(tehran));
  });

  it('keeps latitude width constant, because a degree of latitude does not shrink', () => {
    const height = (b: { minLat: number; maxLat: number }) =>
      b.maxLat - b.minLat;
    expect(height(boundingBox(0, 0, 10))).toBeCloseTo(
      height(boundingBox(60, 0, 10)),
      9,
    );
  });

  it('clamps at the poles instead of producing NaN or Infinity', () => {
    // cos(90°) is ~0 and dividing by it goes to infinity. Floored, so a polar
    // search returns the whole longitude range rather than a broken box.
    const box = boundingBox(90, 0, 10);
    expect(Number.isFinite(box.minLng)).toBe(true);
    expect(Number.isFinite(box.maxLng)).toBe(true);
    expect(box.maxLat).toBe(90);
    expect(box.minLng).toBe(-180);
    expect(box.maxLng).toBe(180);
  });

  it('clamps latitude rather than exceeding ±90', () => {
    const box = boundingBox(-89.9, 0, 100);
    expect(box.minLat).toBe(-90);
  });
});
