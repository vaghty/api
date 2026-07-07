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
