import { DateTime } from 'luxon';
import { nextPayoutRunAt } from './payout-period.util';

const TEHRAN = 'Asia/Tehran';

/** Reads an instant back as Tehran wall-clock, which is what the cron fires on. */
function tehran(instant: Date) {
  const dt = DateTime.fromJSDate(instant).setZone(TEHRAN);
  return { day: dt.day, month: dt.month, year: dt.year, hour: dt.hour };
}

function at(iso: string): Date {
  const dt = DateTime.fromISO(iso, { zone: TEHRAN });
  if (!dt.isValid) throw new Error(`bad fixture date: ${iso}`);
  return dt.toUTC().toJSDate();
}

/**
 * The date a provider is shown for "your next payout".
 *
 * Worth testing beyond its size because every branch is a boundary, and the
 * failure mode is quiet: a date that is one run too early makes the platform
 * look like it missed a payment it never promised.
 */
describe('nextPayoutRunAt', () => {
  it('returns the 16th when the month is in its first half', () => {
    expect(tehran(nextPayoutRunAt(at('2026-08-05T10:00')))).toMatchObject({
      year: 2026,
      month: 8,
      day: 16,
      hour: 3,
    });
  });

  it('returns the 1st of next month when past the 16th', () => {
    expect(tehran(nextPayoutRunAt(at('2026-08-20T10:00')))).toMatchObject({
      year: 2026,
      month: 9,
      day: 1,
      hour: 3,
    });
  });

  it('on the 16th before 03:00, the run is still ahead', () => {
    // The boundary that matters: a provider checking at 2am on a payout day
    // should be told the payout is today, not in two weeks.
    expect(tehran(nextPayoutRunAt(at('2026-08-16T01:30')))).toMatchObject({
      month: 8,
      day: 16,
      hour: 3,
    });
  });

  it('on the 16th after 03:00, the run has passed', () => {
    expect(tehran(nextPayoutRunAt(at('2026-08-16T09:00')))).toMatchObject({
      month: 9,
      day: 1,
      hour: 3,
    });
  });

  it('on the 1st before 03:00, the run is still ahead', () => {
    expect(tehran(nextPayoutRunAt(at('2026-08-01T00:30')))).toMatchObject({
      month: 8,
      day: 1,
      hour: 3,
    });
  });

  it('rolls the year over from the last month', () => {
    // Tehran's calendar year is Persian, but these columns are Gregorian
    // months — December's rollover is the case a `month + 1` would break.
    expect(tehran(nextPayoutRunAt(at('2026-12-20T10:00')))).toMatchObject({
      year: 2027,
      month: 1,
      day: 1,
    });
  });
});
