import { DateTime } from 'luxon';
import {
  computeDay,
  ComputeDayInput,
  findNextAvailable,
  validateSlot,
} from './availability.calculator';
import { TEHRAN_ZONE } from '../providers/utils/tehran-schedule.util';
import { ExceptionType } from '../../common/enums';

/**
 * Full Phase-8.4 matrix (docs/roadmap.md §8.4) against the pure calculator.
 * No mocks — every input is plain data, `nowUtc` is always supplied
 * explicitly, matching the file's own "never Date.now()" contract.
 */

/** luxon: Monday=1..Sunday=7 -> the app's own 0=Sunday..6=Saturday. Computed, never hand-guessed. */
function weekdayOf(date: string): number {
  return DateTime.fromISO(date, { zone: TEHRAN_ZONE }).weekday % 7;
}

function baseInput(overrides: Partial<ComputeDayInput> = {}): ComputeDayInput {
  return {
    date: '2026-08-10',
    weeklyRanges: [],
    exceptions: [],
    reservations: [],
    bufferMin: 0,
    minLeadMin: 0,
    horizonDays: 60,
    nowUtc: new Date('2026-08-01T00:00:00Z'),
    ...overrides,
  };
}

describe('availability.calculator', () => {
  const DATE = '2026-08-10';
  const WEEKDAY = weekdayOf(DATE);

  describe('computeDay — template resolution', () => {
    it('a plain day with one template range and no bookings -> free equals the whole range', () => {
      const result = computeDay(
        baseInput({
          date: DATE,
          weeklyRanges: [
            { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '17:00' },
          ],
        }),
      );
      expect(result.open).toHaveLength(1);
      expect(result.busy).toEqual([]);
      expect(result.free).toEqual(result.open);
    });

    it('zero template rows for the day -> everything empty (closed)', () => {
      const result = computeDay(baseInput({ date: DATE, weeklyRanges: [] }));
      expect(result.open).toEqual([]);
      expect(result.busy).toEqual([]);
      expect(result.free).toEqual([]);
    });

    it('a template row for a DIFFERENT weekday is ignored', () => {
      const otherWeekday = (WEEKDAY + 1) % 7;
      const result = computeDay(
        baseInput({
          date: DATE,
          weeklyRanges: [
            { dayOfWeek: otherWeekday, startTime: '09:00', endTime: '17:00' },
          ],
        }),
      );
      expect(result.open).toEqual([]);
    });

    it('a split day (09-13, 15-20) produces two free blocks; a duration spanning the 13-15 gap does not fit', () => {
      const input = baseInput({
        date: DATE,
        weeklyRanges: [
          { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '13:00' },
          { dayOfWeek: WEEKDAY, startTime: '15:00', endTime: '20:00' },
        ],
      });
      const result = computeDay(input);
      expect(result.free).toHaveLength(2);

      // 12:30 start, 90 min duration -> would need to run through the 13:00-15:00 gap.
      const start = DateTime.fromISO(`${DATE}T12:30`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();
      expect(validateSlot(input, start, 90)).toBe(false);
    });
  });

  describe('computeDay — exceptions', () => {
    it('a day_off exception empties an otherwise-open day', () => {
      const result = computeDay(
        baseInput({
          date: DATE,
          weeklyRanges: [
            { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '17:00' },
          ],
          exceptions: [
            { startTime: null, endTime: null, type: ExceptionType.DAY_OFF },
          ],
        }),
      );
      expect(result.open).toEqual([]);
      expect(result.free).toEqual([]);
    });

    it('a custom_block splits a single range into two', () => {
      const result = computeDay(
        baseInput({
          date: DATE,
          weeklyRanges: [
            { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '17:00' },
          ],
          exceptions: [
            {
              startTime: '12:00',
              endTime: '13:00',
              type: ExceptionType.CUSTOM_BLOCK,
            },
          ],
        }),
      );
      expect(result.open).toHaveLength(2);
    });
  });

  describe('computeDay — reservations and buffer', () => {
    it('back-to-back booking is blocked with a 15-minute buffer, allowed with a 0-minute buffer', () => {
      // Reservation 09:00-10:00 Tehran; candidate slot immediately after, 10:00-10:30.
      const reservationStart = DateTime.fromISO(`${DATE}T09:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      const reservationEnd = DateTime.fromISO(`${DATE}T10:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      const candidateStart = DateTime.fromISO(`${DATE}T10:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();

      const inputWithBuffer = baseInput({
        date: DATE,
        weeklyRanges: [
          { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '17:00' },
        ],
        reservations: [{ startUtc: reservationStart, endUtc: reservationEnd }],
        bufferMin: 15,
      });
      expect(validateSlot(inputWithBuffer, candidateStart, 30)).toBe(false);

      const inputNoBuffer = { ...inputWithBuffer, bufferMin: 0 };
      expect(validateSlot(inputNoBuffer, candidateStart, 30)).toBe(true);
    });

    it('a slot exactly filling a free interval is allowed ([) boundary); ending 1 minute past closing is rejected', () => {
      const input = baseInput({
        date: DATE,
        weeklyRanges: [
          { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '10:00' },
        ],
      });
      const start = DateTime.fromISO(`${DATE}T09:00`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();
      expect(validateSlot(input, start, 60)).toBe(true);
      expect(validateSlot(input, start, 61)).toBe(false);
    });
  });

  describe('computeDay — lead time and booking horizon', () => {
    it('lead time hides only the next N minutes, not the whole day', () => {
      const now = DateTime.fromISO(`${DATE}T09:00`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();
      const input = baseInput({
        date: DATE,
        weeklyRanges: [
          { dayOfWeek: WEEKDAY, startTime: '09:00', endTime: '17:00' },
        ],
        nowUtc: now,
        minLeadMin: 60,
      });
      const result = computeDay(input);
      // Free should start at 10:00 Tehran (09:00 + 60min lead), not 09:00.
      const expectedFreeStart = DateTime.fromISO(`${DATE}T10:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      expect(result.free[0].start).toEqual(expectedFreeStart);
    });

    it('today+horizonDays is bookable; today+horizonDays+1 is not', () => {
      const today = '2026-08-01';
      const weeklyRanges = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        dayOfWeek: d,
        startTime: '09:00',
        endTime: '17:00',
      }));
      const nowUtc = DateTime.fromISO(`${today}T00:00`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();

      const withinHorizon = DateTime.fromISO(today, { zone: TEHRAN_ZONE })
        .plus({ days: 10 })
        .toISODate() as string;
      const beyondHorizon = DateTime.fromISO(today, { zone: TEHRAN_ZONE })
        .plus({ days: 11 })
        .toISODate() as string;

      const withinResult = computeDay(
        baseInput({
          date: withinHorizon,
          weeklyRanges,
          nowUtc,
          horizonDays: 10,
        }),
      );
      expect(withinResult.free.length).toBeGreaterThan(0);

      const beyondResult = computeDay(
        baseInput({
          date: beyondHorizon,
          weeklyRanges,
          nowUtc,
          horizonDays: 10,
        }),
      );
      expect(beyondResult.free).toEqual([]);
      // open/busy still populated so the caller can show WHY it isn't bookable.
      expect(beyondResult.open.length).toBeGreaterThan(0);
    });
  });

  describe('Tehran UTC+3:30 offset — the exact-instant test', () => {
    it('a 20:00 Tehran booking on 2026-08-10 is stored as 16:30 UTC the same date', () => {
      const result = computeDay(
        baseInput({
          date: DATE,
          weeklyRanges: [
            { dayOfWeek: WEEKDAY, startTime: '20:00', endTime: '21:00' },
          ],
        }),
      );
      expect(result.open[0].start.toISOString()).toBe(
        '2026-08-10T16:30:00.000Z',
      );
      expect(result.open[0].end.toISOString()).toBe('2026-08-10T17:30:00.000Z');
    });
  });

  describe('reservation spanning the Tehran midnight boundary', () => {
    it('a 23:00-01:00 Tehran reservation is clipped into both days busy', () => {
      const dayD = '2026-08-10';
      const dayD1 = '2026-08-11';
      const weekdayD = weekdayOf(dayD);
      const weekdayD1 = weekdayOf(dayD1);

      const reservationStart = DateTime.fromISO(`${dayD}T23:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      const reservationEnd = DateTime.fromISO(`${dayD1}T01:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();

      const dayDResult = computeDay(
        baseInput({
          date: dayD,
          // '24:00' is ISO-8601-legal end-of-day midnight (luxon parses it as
          // such) — needed here so day D's open genuinely reaches the Tehran
          // day boundary with no gap, which is what makes the reservation
          // clip cleanly into both days instead of losing a sliver to neither.
          weeklyRanges: [
            { dayOfWeek: weekdayD, startTime: '22:00', endTime: '24:00' },
          ],
          reservations: [
            { startUtc: reservationStart, endUtc: reservationEnd },
          ],
        }),
      );
      expect(dayDResult.busy).toHaveLength(1);
      expect(dayDResult.busy[0].start).toEqual(reservationStart);
      const midnightTehranUtc = DateTime.fromISO(`${dayD1}T00:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      expect(dayDResult.busy[0].end).toEqual(midnightTehranUtc);

      const dayD1Result = computeDay(
        baseInput({
          date: dayD1,
          weeklyRanges: [
            { dayOfWeek: weekdayD1, startTime: '00:00', endTime: '02:00' },
          ],
          reservations: [
            { startUtc: reservationStart, endUtc: reservationEnd },
          ],
        }),
      );
      expect(dayD1Result.busy).toHaveLength(1);
      expect(dayD1Result.busy[0].start).toEqual(midnightTehranUtc);
      expect(dayD1Result.busy[0].end).toEqual(reservationEnd);
    });
  });

  describe('findNextAvailable', () => {
    it('skips a fully-booked today and lands on tomorrow opening', async () => {
      const today = '2026-08-10';
      const tomorrow = DateTime.fromISO(today, { zone: TEHRAN_ZONE })
        .plus({ days: 1 })
        .toISODate() as string;
      const nowUtc = DateTime.fromISO(`${today}T08:00`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();

      const todayStart = DateTime.fromISO(`${today}T09:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      const todayEnd = DateTime.fromISO(`${today}T17:00`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();

      const fetchDayInput = async (
        dateIso: string,
      ): Promise<ComputeDayInput> => {
        if (dateIso === today) {
          return baseInput({
            date: today,
            weeklyRanges: [
              {
                dayOfWeek: weekdayOf(today),
                startTime: '09:00',
                endTime: '17:00',
              },
            ],
            reservations: [{ startUtc: todayStart, endUtc: todayEnd }],
            nowUtc,
            horizonDays: 30,
          });
        }
        return baseInput({
          date: dateIso,
          weeklyRanges: [
            {
              dayOfWeek: weekdayOf(dateIso),
              startTime: '09:00',
              endTime: '17:00',
            },
          ],
          nowUtc,
          horizonDays: 30,
        });
      };

      const result = await findNextAvailable(fetchDayInput, 30, nowUtc);
      const expectedStart = DateTime.fromISO(`${tomorrow}T09:00`, {
        zone: TEHRAN_ZONE,
      })
        .toUTC()
        .toJSDate();
      expect(result).toEqual(expectedStart);
    });

    it('returns null once the horizon is exhausted with nothing fitting', async () => {
      const today = '2026-08-10';
      const nowUtc = DateTime.fromISO(`${today}T08:00`, { zone: TEHRAN_ZONE })
        .toUTC()
        .toJSDate();

      const fetchDayInput = async (dateIso: string): Promise<ComputeDayInput> =>
        baseInput({
          date: dateIso,
          weeklyRanges: [], // permanently closed
          nowUtc,
          horizonDays: 2,
        });

      const result = await findNextAvailable(fetchDayInput, 30, nowUtc);
      expect(result).toBeNull();
    });

    it('returns null without ever calling fetchDayInput when fromUtc is an invalid Date', async () => {
      const fetchDayInput = jest.fn();

      const result = await findNextAvailable(
        fetchDayInput,
        30,
        new Date('not-a-real-date'),
      );

      expect(result).toBeNull();
      expect(fetchDayInput).not.toHaveBeenCalled();
    });
  });
});
