/**
 * Basis-point arithmetic for money.
 *
 * Every configurable rate in the platform (the 3% guarantee fee, the 10%
 * commission, the 30% deposit floor, the 50% mid-window penalty) is stored in
 * basis points rather than as a percentage or a float, so that "3%" is the
 * exact integer 300 and never 0.03 — a value that cannot be represented in
 * binary floating point and would drift under repeated multiplication.
 *
 * All rounding is half-up via Math.round, applied once at the end. Callers
 * that split an amount in two must round ONE side and derive the other as the
 * exact remainder (see the pricing calculators), never round both — rounding
 * each independently is how a Rial gets invented or lost.
 */

/** 10,000 basis points = 100%. */
export const BASIS_POINTS_DENOMINATOR = 10_000;

/**
 * Apply a basis-point rate to an integer Rial amount.
 *
 * Throws rather than silently losing precision if the intermediate product
 * would exceed IEEE-754's exact-integer range. At realistic Iranian prices
 * this is unreachable (a 100,000,000 Rial service against a 100% rate is only
 * 1e12), but money code should fail loudly at the boundary rather than return
 * a number that is quietly off by one.
 */
export function applyBasisPoints(
  amountRial: number,
  basisPoints: number,
): number {
  if (!Number.isInteger(amountRial) || !Number.isInteger(basisPoints)) {
    throw new Error(
      `applyBasisPoints expects integers, got amount=${amountRial} bp=${basisPoints}`,
    );
  }
  if (amountRial < 0 || basisPoints < 0) {
    throw new Error(
      `applyBasisPoints expects non-negative values, got amount=${amountRial} bp=${basisPoints}`,
    );
  }
  const product = amountRial * basisPoints;
  if (!Number.isSafeInteger(product)) {
    throw new Error(
      `applyBasisPoints overflow: ${amountRial} * ${basisPoints} exceeds the exact-integer range`,
    );
  }
  return Math.round(product / BASIS_POINTS_DENOMINATOR);
}

/** Clamp a value into an inclusive range. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
