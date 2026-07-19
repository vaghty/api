import { DateTime } from 'luxon';
import {
  ceilToGrid,
  containsInterval,
  firstFitting,
  Interval,
  intersect,
  mergeOverlapping,
  subtract,
  trimBefore,
} from './interval.util';

/** Minutes-past-midnight-UTC-on-2026-01-01 shorthand, so every test case reads as plain numbers. */
function iv(startMin: number, endMin: number): Interval {
  const base = DateTime.fromISO('2026-01-01T00:00:00Z');
  return {
    start: base.plus({ minutes: startMin }),
    end: base.plus({ minutes: endMin }),
  };
}

function mins(interval: Interval): [number, number] {
  const base = DateTime.fromISO('2026-01-01T00:00:00Z');
  return [
    interval.start.diff(base, 'minutes').minutes,
    interval.end.diff(base, 'minutes').minutes,
  ];
}

describe('interval.util (pure, half-open [start, end) semantics)', () => {
  describe('mergeOverlapping', () => {
    it('merges touching intervals (next.start <= last.end) into one', () => {
      const result = mergeOverlapping([iv(0, 60), iv(60, 120)]);
      expect(result.map(mins)).toEqual([[0, 120]]);
    });

    it('merges overlapping intervals, extending only if the new end is later', () => {
      const result = mergeOverlapping([iv(0, 60), iv(30, 50)]);
      expect(result.map(mins)).toEqual([[0, 60]]);
    });

    it('leaves genuinely separate intervals apart', () => {
      const result = mergeOverlapping([iv(0, 30), iv(60, 90)]);
      expect(result.map(mins)).toEqual([
        [0, 30],
        [60, 90],
      ]);
    });

    it('sorts unsorted input before merging', () => {
      const result = mergeOverlapping([iv(60, 90), iv(0, 30)]);
      expect(result.map(mins)).toEqual([
        [0, 30],
        [60, 90],
      ]);
    });

    it('empty input -> empty output', () => {
      expect(mergeOverlapping([])).toEqual([]);
    });
  });

  describe('subtract', () => {
    it('cut entirely outside base -> base passes through unchanged', () => {
      const result = subtract([iv(0, 60)], [iv(100, 120)]);
      expect(result.map(mins)).toEqual([[0, 60]]);
    });

    it('cut overlapping only the start -> left edge trimmed (right remainder)', () => {
      const result = subtract([iv(0, 60)], [iv(-10, 20)]);
      expect(result.map(mins)).toEqual([[20, 60]]);
    });

    it('cut overlapping only the end -> right edge trimmed (left remainder)', () => {
      const result = subtract([iv(0, 60)], [iv(40, 70)]);
      expect(result.map(mins)).toEqual([[0, 40]]);
    });

    it('cut strictly inside base -> splits into two remainders', () => {
      const result = subtract([iv(0, 60)], [iv(20, 40)]);
      expect(result.map(mins)).toEqual([
        [0, 20],
        [40, 60],
      ]);
    });

    it('cut fully covering base -> nothing survives', () => {
      const result = subtract([iv(10, 20)], [iv(0, 30)]);
      expect(result).toEqual([]);
    });

    it('cut exactly matching base -> nothing survives', () => {
      const result = subtract([iv(0, 60)], [iv(0, 60)]);
      expect(result).toEqual([]);
    });

    it('multiple cuts applied against multiple base intervals', () => {
      const result = subtract(
        [iv(0, 100), iv(200, 300)],
        [iv(10, 20), iv(250, 260)],
      );
      expect(result.map(mins)).toEqual([
        [0, 10],
        [20, 100],
        [200, 250],
        [260, 300],
      ]);
    });

    it('a touching cut (end === base.start) does not remove anything — half-open boundary', () => {
      const result = subtract([iv(60, 120)], [iv(0, 60)]);
      expect(result.map(mins)).toEqual([[60, 120]]);
    });
  });

  describe('intersect', () => {
    it('overlapping pair -> the overlap only', () => {
      const result = intersect([iv(0, 60)], [iv(30, 90)]);
      expect(result.map(mins)).toEqual([[30, 60]]);
    });

    it('no overlap -> empty', () => {
      expect(intersect([iv(0, 30)], [iv(60, 90)])).toEqual([]);
    });

    it('touching (start === end after clamp) -> empty, strict start < end required', () => {
      expect(intersect([iv(0, 60)], [iv(60, 120)])).toEqual([]);
    });

    it('one interval fully containing another -> the contained one', () => {
      const result = intersect([iv(0, 100)], [iv(20, 40)]);
      expect(result.map(mins)).toEqual([[20, 40]]);
    });
  });

  describe('trimBefore', () => {
    it('cutoff before every interval -> unchanged', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = trimBefore([iv(100, 200)], base.plus({ minutes: 50 }));
      expect(result.map(mins)).toEqual([[100, 200]]);
    });

    it('cutoff inside an interval -> clips the front off', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = trimBefore([iv(0, 100)], base.plus({ minutes: 30 }));
      expect(result.map(mins)).toEqual([[30, 100]]);
    });

    it('cutoff after every interval -> everything dropped', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = trimBefore([iv(0, 60)], base.plus({ minutes: 120 }));
      expect(result).toEqual([]);
    });
  });

  describe('containsInterval', () => {
    it('exact match -> true', () => {
      expect(containsInterval([iv(0, 60)], iv(0, 60))).toBe(true);
    });

    it('candidate strictly inside a container -> true', () => {
      expect(containsInterval([iv(0, 100)], iv(20, 40))).toBe(true);
    });

    it('candidate partially overlapping -> false', () => {
      expect(containsInterval([iv(0, 60)], iv(50, 90))).toBe(false);
    });

    it('candidate outside every container -> false', () => {
      expect(containsInterval([iv(0, 30)], iv(60, 90))).toBe(false);
    });

    it('candidate ending exactly at the container end -> true (half-open boundary)', () => {
      expect(containsInterval([iv(0, 60)], iv(30, 60))).toBe(true);
    });

    it('candidate ending 1 minute past the container end -> false', () => {
      expect(containsInterval([iv(0, 60)], iv(30, 61))).toBe(false);
    });
  });

  describe('ceilToGrid', () => {
    const tehran = (iso: string) =>
      DateTime.fromISO(iso, { zone: 'Asia/Tehran' });

    it('leaves an instant already on the grid alone', () => {
      const on = tehran('2026-07-20T14:30');
      expect(ceilToGrid(on, 30, 'Asia/Tehran').toISO()).toBe(on.toISO());
    });

    it('rounds up to the next boundary', () => {
      expect(
        ceilToGrid(tehran('2026-07-20T14:23'), 30, 'Asia/Tehran').toFormat(
          'HH:mm',
        ),
      ).toBe('14:30');
    });

    it('rolls to the next hour when past the half', () => {
      expect(
        ceilToGrid(tehran('2026-07-20T14:31'), 30, 'Asia/Tehran').toFormat(
          'HH:mm',
        ),
      ).toBe('15:00');
    });

    it('anchors to Tehran midnight, not the epoch', () => {
      // Iran is +03:30. An epoch-anchored rounding would land on :00/:30 in
      // UTC, which is :30/:00 in Tehran — the wrong half of every hour.
      const aligned = ceilToGrid(tehran('2026-07-20T09:10'), 30, 'Asia/Tehran');
      expect(aligned.setZone('Asia/Tehran').minute % 30).toBe(0);
    });

    it('is a no-op at granularity 1', () => {
      const odd = tehran('2026-07-20T14:23');
      expect(ceilToGrid(odd, 1, 'Asia/Tehran').toISO()).toBe(odd.toISO());
    });
  });

  describe('firstFitting', () => {
    it('fits in the first interval when it is large enough', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = firstFitting([iv(0, 60)], 30, base);
      expect(result && mins({ start: result, end: result })[0]).toBe(0);
    });

    it('notBefore pushes the candidate start forward within the same interval', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = firstFitting([iv(0, 60)], 20, base.plus({ minutes: 30 }));
      expect(result && mins({ start: result, end: result })[0]).toBe(30);
    });

    it('skips an interval too short for the duration and finds the next one', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = firstFitting([iv(0, 10), iv(100, 200)], 30, base);
      expect(result && mins({ start: result, end: result })[0]).toBe(100);
    });

    it('exact-fit duration at the very end of an interval -> allowed', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = firstFitting([iv(0, 30)], 30, base);
      expect(result).not.toBeNull();
    });

    it('duration one minute over the interval -> rejected for that interval', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = firstFitting([iv(0, 30)], 31, base);
      expect(result).toBeNull();
    });

    it('sorts unsorted input so the earliest fit is always returned', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      const result = firstFitting([iv(100, 200), iv(0, 60)], 10, base);
      expect(result && mins({ start: result, end: result })[0]).toBe(0);
    });

    it('nothing fits anywhere -> null', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      expect(firstFitting([iv(0, 10)], 60, base)).toBeNull();
    });

    it('empty free set -> null', () => {
      const base = DateTime.fromISO('2026-01-01T00:00:00Z');
      expect(firstFitting([], 10, base)).toBeNull();
    });

    it('snaps the answer onto the booking grid', () => {
      // Regression: returning `notBefore` verbatim (15:23) gave the client an
      // instant its 30-minute grid could not render, so it walked forward a
      // day at a time and landed two or three days past a slot that was
      // bookable today.
      const dayStart = DateTime.fromISO('2026-07-20T00:00', {
        zone: 'Asia/Tehran',
      });
      const free = [
        { start: dayStart.set({ hour: 9 }), end: dayStart.set({ hour: 20 }) },
      ];
      const now = dayStart.set({ hour: 15, minute: 23 });

      const fit = firstFitting(free, 50, now, 30, 'Asia/Tehran');

      expect(fit?.setZone('Asia/Tehran').toFormat('HH:mm')).toBe('15:30');
    });

    it('snaps an interval start that is itself off-grid', () => {
      // A booking ending at 14:20 leaves free time starting at 14:20.
      const dayStart = DateTime.fromISO('2026-07-20T00:00', {
        zone: 'Asia/Tehran',
      });
      const free = [
        {
          start: dayStart.set({ hour: 14, minute: 20 }),
          end: dayStart.set({ hour: 18 }),
        },
      ];
      const fit = firstFitting(
        free,
        30,
        dayStart.set({ hour: 9 }),
        30,
        'Asia/Tehran',
      );
      expect(fit?.setZone('Asia/Tehran').toFormat('HH:mm')).toBe('14:30');
    });

    it('rejects an interval that only fits before rounding, not after', () => {
      // 14:20–15:00 fits 30 minutes unaligned, but the first grid point is
      // 14:30 and 14:30+30 = 15:00, which still fits — so widen the gap to
      // prove the re-check works.
      const dayStart = DateTime.fromISO('2026-07-20T00:00', {
        zone: 'Asia/Tehran',
      });
      const free = [
        {
          start: dayStart.set({ hour: 14, minute: 20 }),
          end: dayStart.set({ hour: 14, minute: 55 }),
        },
      ];
      expect(
        firstFitting(free, 30, dayStart.set({ hour: 9 }), 30, 'Asia/Tehran'),
      ).toBeNull();
    });

    it('falls through to a later interval when rounding kills the first', () => {
      const dayStart = DateTime.fromISO('2026-07-20T00:00', {
        zone: 'Asia/Tehran',
      });
      const free = [
        {
          start: dayStart.set({ hour: 14, minute: 20 }),
          end: dayStart.set({ hour: 14, minute: 55 }),
        },
        { start: dayStart.set({ hour: 16 }), end: dayStart.set({ hour: 18 }) },
      ];
      const fit = firstFitting(
        free,
        30,
        dayStart.set({ hour: 9 }),
        30,
        'Asia/Tehran',
      );
      expect(fit?.setZone('Asia/Tehran').toFormat('HH:mm')).toBe('16:00');
    });

    it('defaults to no alignment, preserving the previous contract', () => {
      const dayStart = DateTime.fromISO('2026-07-20T00:00', {
        zone: 'Asia/Tehran',
      });
      const free = [
        { start: dayStart.set({ hour: 9 }), end: dayStart.set({ hour: 20 }) },
      ];
      const now = dayStart.set({ hour: 15, minute: 23 });
      expect(firstFitting(free, 30, now)?.toISO()).toBe(now.toISO());
    });
  });
});
