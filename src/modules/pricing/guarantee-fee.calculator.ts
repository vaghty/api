import { applyBasisPoints } from '../../common/utils/basis-points.util';

/**
 * «ضمانت نوبت» — the client-side fee (docs/سند-مدل-درآمدی-Vaghty.md §1.2).
 *
 * 3% of the SERVICE price, capped. Two details that are easy to get wrong:
 *
 * - The base is the full service price, not the deposit the client chose to
 *   pay. Someone paying 30% and someone paying 100% of the same haircut owe
 *   the same fee, because the fee buys the same guarantee.
 * - The cap is a Rial amount, not a second rate, and it only bites above
 *   roughly 3.3M Toman of service — bridal packages, extensions, multi-session
 *   bookings. Over 95% of ordinary bookings pay the full 3%.
 *
 * The cap must stay admin-configurable: Iranian inflation makes any fixed
 * Rial ceiling stale within 6–12 months (§1.3 is explicit about this).
 */
export function computeGuaranteeFee(
  servicePriceRial: number,
  rateBp: number,
  capRial: number,
): number {
  return Math.min(applyBasisPoints(servicePriceRial, rateBp), capRial);
}
