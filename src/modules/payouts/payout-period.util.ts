import { DateTime } from 'luxon';
import { TEHRAN_ZONE } from '../providers/utils/tehran-schedule.util';

export interface PayoutPeriod {
  /** `Payout.periodStart`/`periodEnd` are `date` columns — Tehran-calendar dates, not instants. */
  periodStartDate: string;
  periodEndDate: string;
  /** The precise UTC instants of those same Tehran-midnight boundaries, for filtering `Reservation.endTime` (`timestamptz`). */
  periodStartUtc: Date;
  periodEndUtc: Date;
}

/**
 * Computes the semi-monthly window that has just closed as of `now`. Matches
 * the default `PAYOUT_CRON` (`0 3 1,15 * *`): firing on the 1st closes out
 * the 16th-of-last-month..1st window; firing on the 15th closes out the
 * 1st..15th window. Generalized over the month's two boundary days (1, 16)
 * rather than special-cased to exactly "1 or 15", so a differently-scheduled
 * or manually-triggered run still produces a sane, non-overlapping period
 * instead of assuming the job only ever fires on those two exact days.
 *
 * Both the `date`-typed columns (`periodStartDate`/`periodEndDate`) and the
 * `timestamptz` query bounds (`periodStartUtc`/`periodEndUtc`) are derived
 * from the SAME Tehran-local `DateTime` values, so the two representations
 * of "the same boundary" can never silently drift apart — the exact class of
 * bug docs/vaghty.md §7 warns about for currency units applies just as much
 * to date/instant conversions.
 */
export function computeClosedPayoutPeriod(now: Date): PayoutPeriod {
  const today = DateTime.fromJSDate(now, { zone: 'utc' })
    .setZone(TEHRAN_ZONE)
    .startOf('day');

  let periodStart: DateTime;
  if (today.day === 1) {
    periodStart = today.minus({ months: 1 }).set({ day: 16 }).startOf('day');
  } else if (today.day <= 16) {
    periodStart = today.set({ day: 1 }).startOf('day');
  } else {
    periodStart = today.set({ day: 16 }).startOf('day');
  }

  const periodStartDate = periodStart.toISODate();
  const periodEndDate = today.toISODate();
  if (!periodStartDate || !periodEndDate) {
    // Unreachable for a DateTime derived from a real `Date` via `startOf('day')`
    // — guarded explicitly rather than asserted away, per docs/roadmap.md §C.1
    // ("no non-null assertions in business logic").
    throw new Error('computeClosedPayoutPeriod produced an invalid date');
  }

  return {
    periodStartDate,
    periodEndDate,
    periodStartUtc: periodStart.toUTC().toJSDate(),
    periodEndUtc: today.toUTC().toJSDate(),
  };
}

/**
 * Builds a PayoutPeriod from two arbitrary Tehran-calendar dates supplied
 * directly — an admin-triggered ad hoc run via POST /admin/payouts/run — as
 * opposed to computeClosedPayoutPeriod's cron-driven "the window that just
 * closed as of now". Both produce the identical shape so
 * PayoutsService.runAggregation never needs to know which path it came from.
 */
export function toPayoutPeriod(
  periodStartDate: string,
  periodEndDate: string,
): PayoutPeriod {
  const periodStart = DateTime.fromISO(periodStartDate, {
    zone: TEHRAN_ZONE,
  }).startOf('day');
  const periodEnd = DateTime.fromISO(periodEndDate, {
    zone: TEHRAN_ZONE,
  }).startOf('day');

  return {
    periodStartDate,
    periodEndDate,
    periodStartUtc: periodStart.toUTC().toJSDate(),
    periodEndUtc: periodEnd.toUTC().toJSDate(),
  };
}

/**
 * The next moment the payout cron will sweep wallets, as of `now`.
 *
 * The mirror of `computeClosedPayoutPeriod`: that one answers "which window
 * just closed", this one answers "when does the next one close", which is the
 * question a provider looking at their earnings screen is actually asking.
 *
 * Derived from the same two boundary days (the 1st and the 16th of each
 * Tehran month) rather than from a second reading of the cron expression, so
 * the two cannot drift. If `PAYOUT_CRON` is ever changed away from
 * `0 3 1,16 * *`, both this and `computeClosedPayoutPeriod` have to move
 * together — which is why they live in the same file.
 */
export function nextPayoutRunAt(now: Date): Date {
  const today = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(TEHRAN_ZONE);

  // 03:00 Tehran, matching the cron's hour field.
  const atThree = (day: DateTime) => day.startOf('day').set({ hour: 3 });

  const firstThisMonth = atThree(today.set({ day: 1 }));
  const sixteenthThisMonth = atThree(today.set({ day: 16 }));

  if (today < firstThisMonth) return firstThisMonth.toUTC().toJSDate();
  if (today < sixteenthThisMonth) return sixteenthThisMonth.toUTC().toJSDate();
  return atThree(today.plus({ months: 1 }).set({ day: 1 }))
    .toUTC()
    .toJSDate();
}
