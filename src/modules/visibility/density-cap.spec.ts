import {
  applyDensityCap,
  sponsoredShare,
  SPONSORED_DENSITY,
} from './density-cap';

const organic = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `o${i}`, sponsored: false }));
const paid = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, sponsored: true }));

describe('applyDensityCap', () => {
  it('returns organic results untouched when nothing is sponsored', () => {
    expect(applyDensityCap(organic(3), [])).toEqual(organic(3));
  });

  it('places a sponsored result first, then one every five positions', () => {
    const result = applyDensityCap(organic(12), paid(3));
    expect(result.map((r) => r.id)).toEqual([
      's0',
      'o0',
      'o1',
      'o2',
      'o3',
      's1',
      'o4',
      'o5',
      'o6',
      'o7',
      's2',
      'o8',
      'o9',
      'o10',
      'o11',
    ]);
  });

  it('never exceeds one sponsored result per five', () => {
    const result = applyDensityCap(organic(20), paid(20));
    for (let end = 1; end <= result.length; end++) {
      const window = result.slice(0, end);
      const allowed = Math.ceil(end / SPONSORED_DENSITY);
      expect(window.filter((r) => r.sponsored).length).toBeLessThanOrEqual(
        allowed,
      );
    }
  });

  it('drops sponsored entries that do not fit rather than piling them at the end', () => {
    // A placement at position 40 is worth nothing to the salon that bought
    // it, and charging for it would be a lie.
    const result = applyDensityCap(organic(4), paid(10));
    expect(result.filter((r) => r.sponsored)).toHaveLength(1);
    expect(result).toHaveLength(5);
  });

  it('shows no ads at all when there are no organic results to space them apart', () => {
    // "Your search found nothing, but here is someone who paid" is the
    // single most trust-destroying page this system could render.
    expect(applyDensityCap([], paid(5))).toEqual([]);
  });

  it('does not show the same provider twice', () => {
    const both = [{ id: 'p1', sponsored: true }];
    const result = applyDensityCap(
      [{ id: 'p1', sponsored: false }, ...organic(6)],
      both,
    );
    expect(result.filter((r) => r.id === 'p1')).toHaveLength(1);
  });

  it('keeps organic order exactly as ranked', () => {
    const result = applyDensityCap(organic(10), paid(2));
    expect(result.filter((r) => !r.sponsored).map((r) => r.id)).toEqual(
      organic(10).map((r) => r.id),
    );
  });

  it('honours a tighter density', () => {
    const result = applyDensityCap(organic(10), paid(5), 10);
    expect(result.filter((r) => r.sponsored)).toHaveLength(2);
  });

  it('refuses a density below one instead of turning the page into ads', () => {
    expect(() => applyDensityCap(organic(5), paid(5), 0)).toThrow(RangeError);
  });

  it('handles empty input on both sides', () => {
    expect(applyDensityCap([], [])).toEqual([]);
  });
});

describe('sponsoredShare', () => {
  it('is zero for an empty page', () => {
    expect(sponsoredShare([])).toBe(0);
  });

  it('reports the fraction of a page that is paid placement', () => {
    expect(sponsoredShare(applyDensityCap(organic(20), paid(4)))).toBeCloseTo(
      4 / 24,
    );
  });

  it('stays at one in five even when every provider has bought placement', () => {
    // The honest guarantee is per-prefix, not per-page: a page that ends
    // mid-block (63 results, 13 sponsored) is fractionally over 1/5 simply
    // because the last block is incomplete. Truncating to whole blocks —
    // which is what a paginated page actually renders — is exactly 1/5.
    const page = applyDensityCap(organic(50), paid(50));
    const wholeBlocks = page.length - (page.length % SPONSORED_DENSITY);
    expect(sponsoredShare(page.slice(0, wholeBlocks))).toBe(
      1 / SPONSORED_DENSITY,
    );
    expect(sponsoredShare(page)).toBeLessThan(0.21);
  });
});
