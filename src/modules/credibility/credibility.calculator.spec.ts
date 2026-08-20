import { assessCredibility, canBook } from './credibility.calculator';
import { CredibilityTier } from '../../common/enums';

const base = {
  noShowCount: 0,
  lateCancelCount: 0,
  completedCount: 0,
  strikesToMaxFloor: 2,
};

describe('assessCredibility', () => {
  it('starts a client with no history at NEW and no personal floor', () => {
    expect(assessCredibility(base)).toEqual({
      tier: CredibilityTier.NEW,
      effectiveMinDepositBp: 0,
    });
  });

  it('labels a client with completions GOOD, still with no personal floor', () => {
    // The reward for good behaviour is the absence of a penalty — it costs
    // the platform nothing, which is exactly why the doc recommends it.
    expect(assessCredibility({ ...base, completedCount: 7 })).toEqual({
      tier: CredibilityTier.GOOD,
      effectiveMinDepositBp: 0,
    });
  });

  it('warns on the first no-show without charging for it', () => {
    expect(assessCredibility({ ...base, noShowCount: 1 })).toEqual({
      tier: CredibilityTier.WATCH,
      effectiveMinDepositBp: 0,
    });
  });

  it('demands full prepayment at the strike threshold', () => {
    expect(assessCredibility({ ...base, noShowCount: 2 })).toEqual({
      tier: CredibilityTier.RESTRICTED,
      effectiveMinDepositBp: 10_000,
    });
  });

  it('suspends one strike past the threshold', () => {
    expect(assessCredibility({ ...base, noShowCount: 3 })).toEqual({
      tier: CredibilityTier.SUSPENDED,
      effectiveMinDepositBp: 10_000,
    });
  });

  it('follows the admin-configured threshold rather than a hard-coded 2', () => {
    const strict = { ...base, noShowCount: 1, strikesToMaxFloor: 1 };
    expect(assessCredibility(strict).tier).toBe(CredibilityTier.RESTRICTED);

    const lenient = { ...base, noShowCount: 3, strikesToMaxFloor: 5 };
    expect(lenient.noShowCount).toBeLessThan(lenient.strikesToMaxFloor);
    expect(assessCredibility(lenient).tier).toBe(CredibilityTier.WATCH);
  });

  it('treats a nonsensical zero threshold as one strike, not as instant suspension', () => {
    // Guards against an admin typing 0 into the setting and locking every
    // client in the country out of the platform on their first no-show.
    expect(
      assessCredibility({ ...base, noShowCount: 1, strikesToMaxFloor: 0 }).tier,
    ).toBe(CredibilityTier.RESTRICTED);
  });

  it('does not let completions offset a no-show', () => {
    // A regular who no-shows twice is still someone a salon cannot hold time
    // for on trust; volume is not a defence.
    expect(
      assessCredibility({ ...base, noShowCount: 2, completedCount: 50 }).tier,
    ).toBe(CredibilityTier.RESTRICTED);
  });

  it('never raises the floor for late cancellations alone', () => {
    // A late cancel already costs money through the cancellation tiers.
    // Charging for it twice would be double jeopardy.
    expect(assessCredibility({ ...base, lateCancelCount: 9 })).toEqual({
      tier: CredibilityTier.NEW,
      effectiveMinDepositBp: 0,
    });
  });
});

describe('canBook', () => {
  it('blocks only the suspended tier', () => {
    expect(canBook(CredibilityTier.SUSPENDED)).toBe(false);
    for (const tier of [
      CredibilityTier.NEW,
      CredibilityTier.GOOD,
      CredibilityTier.WATCH,
      CredibilityTier.RESTRICTED,
    ]) {
      expect(canBook(tier)).toBe(true);
    }
  });
});
