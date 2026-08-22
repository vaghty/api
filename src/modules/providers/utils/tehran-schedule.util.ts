import { DateTime } from 'luxon';

/**
 * Every working-hours/exception time is authored and displayed in the
 * provider's local time — Asia/Tehran is a fixed constant for V1 (no
 * multi-timezone providers), per docs/roadmap.md §C.2.
 */
export const TEHRAN_ZONE = 'Asia/Tehran';

/**
 * Converts a local wall-clock range ("this date, this HH:mm to this HH:mm,
 * in Tehran") into the UTC instants Postgres/JS actually store and compare.
 * Iran's UTC+3:30 offset is exactly why this always goes through luxon's zone
 * math instead of a hand-rolled +/-3.5h shift, which is a one-line landmine.
 *
 * Deliberately narrow: this is NOT the Phase 8 availability calculator (which
 * computes open/busy/free for a whole day). It only answers the question
 * Phase 7's working-hours/exception warnings need — "what UTC instant does
 * this one local range correspond to on this one date" — so a specific
 * already-confirmed reservation can be checked against a new template
 * without pulling forward Phase 8's broader (and separately-owned) scope.
 */
export function localRangeToUtcInterval(
  date: string,
  startTime: string,
  endTime: string,
): { start: Date; end: Date } {
  const start = DateTime.fromISO(`${date}T${startTime}`, {
    zone: TEHRAN_ZONE,
  })
    .toUTC()
    .toJSDate();
  const end = DateTime.fromISO(`${date}T${endTime}`, { zone: TEHRAN_ZONE })
    .toUTC()
    .toJSDate();
  return { start, end };
}

/**
 * Converts an inclusive range of Tehran calendar dates into the half-open UTC
 * interval `[start, end)` that Postgres actually compares against.
 *
 * The end is the START of the day AFTER `toDate`, not the end of `toDate`:
 * a reservation at 23:59:59.999 local on the last day belongs to the range,
 * and "23:59:59.999" as a literal is the kind of boundary that quietly drops
 * a booking once someone changes a column's precision. Half-open has no such
 * edge.
 *
 * Iran's UTC+3:30 offset is exactly why this goes through luxon's zone maths
 * rather than a hand-rolled ±3.5h shift.
 */
export function tehranDateRangeToUtcInterval(
  fromDate: string,
  toDate: string,
): { start: Date; end: Date } {
  const start = DateTime.fromISO(fromDate, { zone: TEHRAN_ZONE })
    .startOf('day')
    .toUTC()
    .toJSDate();
  const end = DateTime.fromISO(toDate, { zone: TEHRAN_ZONE })
    .startOf('day')
    .plus({ days: 1 })
    .toUTC()
    .toJSDate();
  return { start, end };
}

/**
 * Inclusive day count across a Tehran date range — `2026-08-01`..`2026-08-01`
 * is 1 day, not 0. Computed on calendar dates in the Tehran zone, so a DST
 * transition (Iran has none today, but the zone database is not a promise)
 * cannot turn 62 days into 61.98 and round the bound away.
 */
export function tehranInclusiveDayCount(
  fromDate: string,
  toDate: string,
): number {
  const from = DateTime.fromISO(fromDate, { zone: TEHRAN_ZONE }).startOf('day');
  const to = DateTime.fromISO(toDate, { zone: TEHRAN_ZONE }).startOf('day');
  return to.diff(from, 'days').days + 1;
}
