import { DateTime } from 'luxon';
import {
  Interval,
  containsInterval,
  firstFitting,
  intersect,
  mergeOverlapping,
  subtract,
  trimBefore,
} from '../../common/utils/interval.util';
import { TEHRAN_ZONE } from '../providers/utils/tehran-schedule.util';
import { ExceptionType } from '../../common/enums';

/**
 * The pure slot-math kernel of the app — deliberately isolated with ZERO
 * @nestjs/typeorm imports (grep-checkable: `grep -n "from '@nestjs\|from
 * 'typeorm" src/modules/availability/availability.calculator.ts` must return
 * nothing). Everything here is plain data in, plain data out, so the highest-
 * risk logic in the product (what looks bookable, what doesn't) can be
 * reasoned about and tested without a database, a request, or a clock.
 *
 * `now` is always an injected parameter, never `Date.now()` — that's what
 * makes this deterministic and unit-testable. The Nest-facing
 * AvailabilityService (same directory) owns fetching repository rows and
 * injecting the real clock.
 */

/** The public UTC-instant boundary type: everything outside this file deals in plain Dates, never luxon DateTimes. */
export interface UtcInterval {
  start: Date;
  end: Date;
}

export interface ComputeDayInput {
  /** Calendar date being viewed, YYYY-MM-DD, interpreted in the provider's timezone (Asia/Tehran). */
  date: string;
  /** Weekly template rows for ALL days — the calculator picks the matching weekday itself (0 = Sunday). */
  weeklyRanges: { dayOfWeek: number; startTime: string; endTime: string }[];
  /** Exceptions whose `date` equals the input date. */
  exceptions: {
    startTime: string | null;
    endTime: string | null;
    type: ExceptionType;
  }[];
  /** held + confirmed reservations overlapping the day, as UTC instants. */
  reservations: { startUtc: Date; endUtc: Date }[];
  /** Cleanup gap appended after each reservation. */
  bufferMin: number;
  /** Nothing bookable sooner than now + this. */
  minLeadMin: number;
  /** Nothing bookable after today + this. */
  horizonDays: number;
  /** ALWAYS injected — Date.now() inside this file would make it untestable. */
  nowUtc: Date;
}

export interface DayAvailability {
  /** Template minus day-offs/custom blocks — what the calendar renders as the workday. */
  open: UtcInterval[];
  /** Reservations + buffers, merged, clipped to `open`. */
  busy: UtcInterval[];
  /** `open` minus `busy` minus the lead-time cutoff. */
  free: UtcInterval[];
}

function toUtcInterval(i: Interval): UtcInterval {
  return { start: i.start.toJSDate(), end: i.end.toJSDate() };
}

function fromUtcDate(d: Date): DateTime {
  return DateTime.fromJSDate(d, { zone: 'utc' });
}

/** Converts one local `HH:mm`–`HH:mm` wall-clock range on `date` (Asia/Tehran) into a UTC Interval. */
function localRangeToInterval(
  date: string,
  startTime: string,
  endTime: string,
): Interval {
  return {
    start: DateTime.fromISO(`${date}T${startTime}`, {
      zone: TEHRAN_ZONE,
    }).toUTC(),
    end: DateTime.fromISO(`${date}T${endTime}`, { zone: TEHRAN_ZONE }).toUTC(),
  };
}

/** luxon: Monday=1..Sunday=7 -> the app's own 0=Sunday..6=Saturday (same idiom used throughout the providers module). */
function tehranWeekday(date: string): number {
  return DateTime.fromISO(date, { zone: TEHRAN_ZONE }).weekday % 7;
}

/**
 * Computes open/busy/free for one calendar day. Algorithm, in order:
 * 1. Resolve the day's template ranges for its Tehran weekday.
 * 2. Apply exceptions: a day_off empties `open`; each custom_block subtracts
 *    its range.
 * 3. `busy` = reservations extended by bufferMin, merged, clipped to `open`.
 * 4. `free` = `open` minus `busy`, minus everything before now+minLeadMin.
 * 5. Beyond the booking horizon, `free` is forced empty — `open`/`busy` still
 *    come back so a caller can show *why* a far-future day isn't bookable.
 */
export function computeDay(input: ComputeDayInput): DayAvailability {
  const weekday = tehranWeekday(input.date);

  let open = mergeOverlapping(
    input.weeklyRanges
      .filter((r) => r.dayOfWeek === weekday)
      .map((r) => localRangeToInterval(input.date, r.startTime, r.endTime)),
  );

  const dayOff = input.exceptions.some((e) => e.type === ExceptionType.DAY_OFF);
  if (dayOff) {
    open = [];
  } else {
    const blocks = input.exceptions
      .filter(
        (e) =>
          e.type === ExceptionType.CUSTOM_BLOCK &&
          e.startTime !== null &&
          e.endTime !== null,
      )
      .map((e) =>
        localRangeToInterval(
          input.date,
          e.startTime as string,
          e.endTime as string,
        ),
      );
    open = subtract(open, blocks);
  }

  const bufferedReservations = input.reservations.map((r) => ({
    start: fromUtcDate(r.startUtc),
    end: fromUtcDate(r.endUtc).plus({ minutes: input.bufferMin }),
  }));
  const busy = intersect(mergeOverlapping(bufferedReservations), open);

  const leadCutoff = fromUtcDate(input.nowUtc).plus({
    minutes: input.minLeadMin,
  });
  let free = trimBefore(subtract(open, busy), leadCutoff);

  const todayTehran = fromUtcDate(input.nowUtc)
    .setZone(TEHRAN_ZONE)
    .startOf('day');
  const dateTehran = DateTime.fromISO(input.date, {
    zone: TEHRAN_ZONE,
  }).startOf('day');
  if (dateTehran > todayTehran.plus({ days: input.horizonDays })) {
    free = [];
  }

  return {
    open: open.map(toUtcInterval),
    busy: busy.map(toUtcInterval),
    free: free.map(toUtcInterval),
  };
}

/**
 * Application-level slot check: recomputes the day and asks whether
 * [startUtc, startUtc+durationMin) fits inside one free interval. This is
 * the first line of defense — the DB's `no_overlapping_reservations`
 * EXCLUDE constraint remains the last line of defense under real
 * concurrency (see ReservationRepository.insertHold).
 */
export function validateSlot(
  input: ComputeDayInput,
  startUtc: Date,
  durationMin: number,
): boolean {
  const { free } = computeDay(input);
  const candidate: Interval = {
    start: fromUtcDate(startUtc),
    end: fromUtcDate(startUtc).plus({ minutes: durationMin }),
  };
  const freeIntervals = free.map((f) => ({
    start: fromUtcDate(f.start),
    end: fromUtcDate(f.end),
  }));
  return containsInterval(freeIntervals, candidate);
}

/**
 * Scans day by day from `fromUtc`'s Tehran date until either a fitting free
 * slot is found or the booking horizon is exhausted. `fetchDayInput` is an
 * injected async callback (dependency inversion) so this file still imports
 * no database/HTTP framework — the caller (AvailabilityService) owns actually
 * hitting the repositories, one day at a time.
 */
export async function findNextAvailable(
  fetchDayInput: (dateIso: string) => Promise<ComputeDayInput>,
  durationMin: number,
  fromUtc: Date,
  /**
   * Snaps the answer onto the grid the booking UI renders. Defaults to 1
   * (no alignment) only so existing callers keep compiling; real callers pass
   * `booking.slotGranularityMinutes`. An unaligned answer is unusable to a
   * 30-minute grid — see firstFitting's header for what that caused.
   */
  granularityMin = 1,
): Promise<Date | null> {
  const notBefore = fromUtcDate(fromUtc);
  let cursor = fromUtcDate(fromUtc).setZone(TEHRAN_ZONE).startOf('day');

  // Bound is re-derived from each day's own input so no separate horizon
  // parameter is needed; it is constant across days in practice (same
  // provider, same config) but re-read defensively rather than assumed.
  while (true) {
    const dateIso = cursor.toISODate();
    if (!dateIso) {
      return null;
    }

    const input = await fetchDayInput(dateIso);
    const { free } = computeDay(input);
    const freeIntervals = free.map((f) => ({
      start: fromUtcDate(f.start),
      end: fromUtcDate(f.end),
    }));
    const fit = firstFitting(
      freeIntervals,
      durationMin,
      notBefore,
      granularityMin,
      TEHRAN_ZONE,
    );
    if (fit) {
      return fit.toJSDate();
    }

    const todayTehran = fromUtcDate(input.nowUtc)
      .setZone(TEHRAN_ZONE)
      .startOf('day');
    const horizonEnd = todayTehran.plus({ days: input.horizonDays });
    if (cursor >= horizonEnd) {
      return null;
    }
    cursor = cursor.plus({ days: 1 });
  }
}
