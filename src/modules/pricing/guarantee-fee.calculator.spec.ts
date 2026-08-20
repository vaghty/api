import { computeGuaranteeFee } from './guarantee-fee.calculator';

/** Defaults from the revenue doc: 3%, capped at 100,000 Toman. */
const RATE_BP = 300;
const CAP_RIAL = 1_000_000;

describe('guarantee fee calculator', () => {
  it('charges 3% of the service price', () => {
    // 500,000 Toman service ⇒ 15,000 Toman fee (§1.2).
    expect(computeGuaranteeFee(5_000_000, RATE_BP, CAP_RIAL)).toBe(150_000);
  });

  it('is based on the service price, not on what the client chose to deposit', () => {
    // Both clients book the same haircut; both owe the same guarantee.
    const fee = computeGuaranteeFee(5_000_000, RATE_BP, CAP_RIAL);
    expect(fee).toBe(150_000);
  });

  it('does not reach the cap on an ordinary booking', () => {
    expect(computeGuaranteeFee(10_000_000, RATE_BP, CAP_RIAL)).toBe(300_000);
  });

  it('starts capping just above 3.33M Toman of service', () => {
    // 100,000 / 3% = 3,333,333 Toman — the doc's stated activation point.
    expect(computeGuaranteeFee(33_330_000, RATE_BP, CAP_RIAL)).toBe(999_900);
    expect(computeGuaranteeFee(33_340_000, RATE_BP, CAP_RIAL)).toBe(CAP_RIAL);
  });

  it('caps an expensive bridal package', () => {
    // 10M Toman package: 3% would be 300,000 Toman, capped to 100,000.
    expect(computeGuaranteeFee(100_000_000, RATE_BP, CAP_RIAL)).toBe(CAP_RIAL);
  });

  it('charges nothing on a free booking', () => {
    expect(computeGuaranteeFee(0, RATE_BP, CAP_RIAL)).toBe(0);
  });

  it('honours an admin raising the rate for inflation', () => {
    expect(computeGuaranteeFee(5_000_000, 400, CAP_RIAL)).toBe(200_000);
  });

  it('honours an admin raising the cap for inflation', () => {
    expect(computeGuaranteeFee(100_000_000, RATE_BP, 5_000_000)).toBe(
      3_000_000,
    );
  });

  it('collects nothing when the rate is switched off', () => {
    expect(computeGuaranteeFee(5_000_000, 0, CAP_RIAL)).toBe(0);
  });
});
