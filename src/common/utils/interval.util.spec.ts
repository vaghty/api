import { DateTime } from 'luxon';
import {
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
  });
});
