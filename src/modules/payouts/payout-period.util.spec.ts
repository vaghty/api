import {
  computeClosedPayoutPeriod,
  toPayoutPeriod,
} from './payout-period.util';

describe('computeClosedPayoutPeriod', () => {
  it('firing on the 1st closes out the 16th-of-last-month..1st window', () => {
    const now = new Date('2026-09-01T03:00:00Z'); // ~06:30 Tehran on the 1st
    const period = computeClosedPayoutPeriod(now);
    expect(period.periodStartDate).toBe('2026-08-16');
    expect(period.periodEndDate).toBe('2026-09-01');
  });

  it('firing on the 15th (<=16 branch) closes out the 1st..15th window', () => {
    const now = new Date('2026-08-15T03:00:00Z');
    const period = computeClosedPayoutPeriod(now);
    expect(period.periodStartDate).toBe('2026-08-01');
    expect(period.periodEndDate).toBe('2026-08-15');
  });

  it('firing on the 16th (still <=16) closes out the 1st..16th window', () => {
    const now = new Date('2026-08-16T03:00:00Z');
    const period = computeClosedPayoutPeriod(now);
    expect(period.periodStartDate).toBe('2026-08-01');
    expect(period.periodEndDate).toBe('2026-08-16');
  });

  it('firing on the 17th (else branch) closes out the 16th..17th window', () => {
    const now = new Date('2026-08-17T03:00:00Z');
    const period = computeClosedPayoutPeriod(now);
    expect(period.periodStartDate).toBe('2026-08-16');
    expect(period.periodEndDate).toBe('2026-08-17');
  });

  it('a January 1st correctly rolls the start month back to the previous December', () => {
    const now = new Date('2027-01-01T03:00:00Z');
    const period = computeClosedPayoutPeriod(now);
    expect(period.periodStartDate).toBe('2026-12-16');
    expect(period.periodEndDate).toBe('2027-01-01');
  });

  it('periodStartUtc/periodEndUtc are the exact UTC instants of the same Tehran-midnight boundaries', () => {
    const now = new Date('2026-08-15T03:00:00Z');
    const period = computeClosedPayoutPeriod(now);
    // 2026-08-01 00:00 Tehran == 2026-07-31T20:30:00.000Z (UTC+3:30)
    expect(period.periodStartUtc.toISOString()).toBe(
      '2026-07-31T20:30:00.000Z',
    );
    // 2026-08-15 00:00 Tehran == 2026-08-14T20:30:00.000Z
    expect(period.periodEndUtc.toISOString()).toBe('2026-08-14T20:30:00.000Z');
  });
});

describe('toPayoutPeriod', () => {
  it('builds a period from two explicit Tehran-calendar dates', () => {
    const period = toPayoutPeriod('2026-08-01', '2026-08-15');
    expect(period.periodStartDate).toBe('2026-08-01');
    expect(period.periodEndDate).toBe('2026-08-15');
    expect(period.periodStartUtc.toISOString()).toBe(
      '2026-07-31T20:30:00.000Z',
    );
    expect(period.periodEndUtc.toISOString()).toBe('2026-08-14T20:30:00.000Z');
  });
});
