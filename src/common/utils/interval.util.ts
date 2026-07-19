import { DateTime } from 'luxon';

/**
 * Pure, zone-agnostic interval arithmetic — the building blocks for the
 * Phase 8 availability calculator. Every interval is half-open [start, end),
 * matching Postgres `tstzrange`'s default: this is what guarantees the app's
 * slot math and the `no_overlapping_reservations` EXCLUDE constraint can
 * never disagree at a touching boundary (a 10:00–11:00 booking and an
 * 11:00–12:00 booking do not overlap, here or in the database).
 *
 * Nothing here knows about Asia/Tehran or any other zone — callers convert
 * local wall-clock ranges to UTC `DateTime`s before calling in. Keeping this
 * file zone- and domain-ignorant is what makes it reusable pure math instead
 * of availability-specific logic, and keeps `common/` free of any dependency
 * on a specific feature module.
 */
export interface Interval {
  start: DateTime;
  end: DateTime;
}

/** A fixed, unrealistically-early anchor used internally to express "everything before X" as a normal interval instead of a magic -Infinity value. */
const EPOCH = DateTime.fromMillis(0, { zone: 'utc' });

function sortByStart(intervals: Interval[]): Interval[] {
  return [...intervals].sort((a, b) => a.start.toMillis() - b.start.toMillis());
}

/**
 * Merges overlapping AND touching intervals (next.start <= current.end) into
 * one. Touching intervals are merged here (unlike the [) overlap test used
 * elsewhere) because this produces a clean, minimal set of busy/open blocks
 * for display and further math — two back-to-back reservations should read
 * as one continuous busy block, not two adjacent ones.
 */
export function mergeOverlapping(intervals: Interval[]): Interval[] {
  const sorted = sortByStart(intervals);
  const merged: Interval[] = [];
  for (const current of sorted) {
    const last = merged[merged.length - 1];
    if (last && current.start <= last.end) {
      if (current.end > last.end) {
        last.end = current.end;
      }
    } else {
      merged.push({ start: current.start, end: current.end });
    }
  }
  return merged;
}

/**
 * Removes every portion of `cut` from `base`. A single base interval can be
 * split into two fragments when a cut interval falls strictly inside it
 * (e.g. a custom-block exception in the middle of a working-hours range).
 */
export function subtract(base: Interval[], cut: Interval[]): Interval[] {
  const cuts = sortByStart(cut);
  let result = sortByStart(base);

  for (const c of cuts) {
    const next: Interval[] = [];
    for (const b of result) {
      // No overlap: b passes through untouched.
      if (c.end <= b.start || c.start >= b.end) {
        next.push(b);
        continue;
      }
      // Left remainder.
      if (c.start > b.start) {
        next.push({ start: b.start, end: c.start });
      }
      // Right remainder.
      if (c.end < b.end) {
        next.push({ start: c.end, end: b.end });
      }
      // Full overlap (c fully covers b): nothing survives.
    }
    result = next;
  }
  return sortByStart(result);
}

/**
 * Pairwise overlap of two interval sets. Required by the availability
 * calculator's "busy = reservations+buffer, clipped to open" step — that's
 * an intersection, not a subtraction, so `subtract` alone can't express it.
 */
export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const x of sortByStart(a)) {
    for (const y of sortByStart(b)) {
      const start = x.start > y.start ? x.start : y.start;
      const end = x.end < y.end ? x.end : y.end;
      if (start < end) {
        result.push({ start, end });
      }
    }
  }
  return sortByStart(result);
}

/**
 * Removes any portion of `intervals` before `cutoff` — drops intervals
 * entirely before it, clips the ones straddling it. Implements the
 * availability calculator's lead-time cutoff ("nothing bookable sooner than
 * now + minLeadMin") via `subtract` against a fixed epoch anchor, so callers
 * never have to construct an artificial -Infinity interval themselves.
 */
export function trimBefore(
  intervals: Interval[],
  cutoff: DateTime,
): Interval[] {
  return subtract(intervals, [{ start: EPOCH, end: cutoff }]);
}

/** True iff some interval in `container` fully contains `candidate` ([start, end) within [cStart, cEnd)). */
export function containsInterval(
  container: Interval[],
  candidate: Interval,
): boolean {
  return container.some(
    (c) => candidate.start >= c.start && candidate.end <= c.end,
  );
}

/**
 * Rounds `instant` UP to the next `granularityMin` boundary, measured from
 * that instant's own local midnight in `zone`.
 *
 * Anchored to local midnight rather than to the epoch because the booking
 * grid a client sees is a local-day grid. Iran's +03:30 offset means a
 * naive epoch-anchored rounding would land on the wrong half of every hour.
 * An instant already on a boundary is returned unchanged.
 */
export function ceilToGrid(
  instant: DateTime,
  granularityMin: number,
  zone: string,
): DateTime {
  if (granularityMin <= 1) return instant;

  const local = instant.setZone(zone);
  const dayStart = local.startOf('day');
  const minutesIn = local.diff(dayStart, 'minutes').minutes;
  const ceiled = Math.ceil(minutesIn / granularityMin) * granularityMin;
  return dayStart.plus({ minutes: ceiled }).setZone(instant.zone);
}

/**
 * The first point in any of `free`, no earlier than `notBefore`, where a
 * `durationMin`-long slot fits before that interval's end. `free` does not
 * need to be pre-sorted — this sorts defensively so the first fit found is
 * always the earliest one. Returns null if nothing fits before the last
 * interval ends.
 *
 * `granularityMin` snaps the answer onto the booking grid the client actually
 * renders. Without it this returns `notBefore` verbatim — an arbitrary
 * wall-clock minute like 15:23 — which no 30-minute grid can represent. The
 * client then fails to place the slot, silently walks forward a day at a
 * time looking for one it can, and lands two or three days past a slot that
 * was bookable today. Returning a slot the product cannot offer is a bug in
 * this function, not in the caller that could not use it.
 */
export function firstFitting(
  free: Interval[],
  durationMin: number,
  notBefore: DateTime,
  granularityMin = 1,
  zone = 'UTC',
): DateTime | null {
  for (const interval of sortByStart(free)) {
    const earliest =
      interval.start > notBefore ? interval.start : notBefore;
    const candidateStart = ceilToGrid(earliest, granularityMin, zone);
    const candidateEnd = candidateStart.plus({ minutes: durationMin });
    // Rounding up can push the candidate past this interval entirely, so the
    // lower bound has to be re-checked, not assumed.
    if (candidateStart >= interval.start && candidateEnd <= interval.end) {
      return candidateStart;
    }
  }
  return null;
}
