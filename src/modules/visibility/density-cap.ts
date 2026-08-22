/**
 * The one-in-five rule (revenue doc §5.1), as a pure function.
 *
 * A results page that is mostly paid placement stops being a search result
 * and becomes an advertisement, and clients learn to distrust the ordering
 * within a week. The doc caps sponsored results at one in every five, and
 * the cap belongs here rather than in each caller — a ranking path that
 * forgot to apply it would degrade the product silently and profitably,
 * which is the worst combination for a rule to have.
 *
 * NOTE: the public API has no search endpoint yet, so nothing calls this in
 * production today. It exists now, tested, so that whoever builds ranking
 * interleaves through this function rather than reinventing the rule.
 */

/** One sponsored result per this many results, at most. */
export const SPONSORED_DENSITY = 5;

export interface RankedItem {
  /**
   * The identity of the THING being ranked — a provider — not of the
   * placement that bought the slot. The de-duplication below turns on this,
   * so a salon that already appears organically is not shown a second time
   * as an ad.
   */
  readonly id: string;

  readonly sponsored: boolean;

  /**
   * Which placement seated this item, when one did.
   *
   * Separate from `id` because the two answer different questions and
   * conflating them breaks one of them. De-duplication needs the provider
   * ("is this salon already on the page?"); billing needs the placement
   * ("which campaign do I charge for this impression?"). A single field
   * cannot be both, and whichever meaning it took, the other behaviour
   * silently stopped working — dedupe comparing placement ids to provider
   * ids matches nothing, and impressions keyed on provider ids record
   * nothing.
   *
   * Optional so an organic item simply omits it.
   */
  readonly placementId?: string;
}

/**
 * Interleave sponsored results into organic ones at no more than one per
 * `density` positions.
 *
 * Organic order is never disturbed — a sponsored slot displaces nothing, it
 * is inserted between. Sponsored entries that do not fit are dropped rather
 * than appended at the end, because a placement at position 40 is worth
 * nothing to the salon that paid for it and charging for it would be a lie.
 *
 * The first slot is deliberately position 0: the top result is the one worth
 * selling, and holding it back to position 5 would make the whole product
 * unsellable while still showing ads.
 */
export function applyDensityCap<T extends RankedItem>(
  organic: readonly T[],
  sponsored: readonly T[],
  density = SPONSORED_DENSITY,
): T[] {
  if (density < 1) {
    // A nonsensical config must not mean "every slot is an ad".
    throw new RangeError('density must be at least 1');
  }
  if (sponsored.length === 0) {
    return [...organic];
  }

  const organicQueue = [...organic];
  const sponsoredQueue = [...sponsored];
  const output: T[] = [];
  const seen = new Set<string>();

  while (organicQueue.length > 0 || sponsoredQueue.length > 0) {
    const atSponsoredSlot = output.length % density === 0;

    // A sponsored slot only fills when there is organic content left to
    // space the next one apart from it. Without this, a thin result set
    // degenerates into a page that is mostly advertising — the exact
    // outcome the cap exists to prevent, and it would show up precisely on
    // the narrow searches where trust matters most.
    if (
      atSponsoredSlot &&
      sponsoredQueue.length > 0 &&
      organicQueue.length > 0
    ) {
      const next = sponsoredQueue.shift() as T;
      // A provider already shown organically must not appear twice — the
      // duplicate reads as a bug to the client and wastes the placement.
      if (!seen.has(next.id)) {
        seen.add(next.id);
        output.push(next);
      }
      continue;
    }

    if (organicQueue.length === 0) {
      break;
    }

    const next = organicQueue.shift() as T;
    if (seen.has(next.id)) {
      continue;
    }
    seen.add(next.id);
    output.push(next);
  }

  return output;
}

/** How many of the results in a rendered page are sponsored. */
export function sponsoredShare(items: readonly RankedItem[]): number {
  if (items.length === 0) {
    return 0;
  }
  return items.filter((item) => item.sponsored).length / items.length;
}
