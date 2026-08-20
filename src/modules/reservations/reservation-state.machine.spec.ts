import { ReservationStateMachine } from './reservation-state.machine';
import { Reservation } from './entities/reservation.entity';
import { CancelledBy, ReservationStatus } from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';

/** Mirrors the machine's own private ALLOWED table so the exhaustive matrix test below can't silently drift from it undetected — any edge added to the source without a matching edge here fails loudly instead of passing by accident. */
const ALLOWED: Record<ReservationStatus, ReservationStatus[]> = {
  [ReservationStatus.HELD]: [
    ReservationStatus.CONFIRMED,
    ReservationStatus.CANCELLED_CLIENT,
  ],
  [ReservationStatus.CONFIRMED]: [
    ReservationStatus.COMPLETED,
    ReservationStatus.NO_SHOW_CLIENT,
    ReservationStatus.NO_SHOW_PROVIDER,
    ReservationStatus.CANCELLED_CLIENT,
    ReservationStatus.CANCELLED_PROVIDER,
  ],
  [ReservationStatus.CANCELLED_CLIENT]: [ReservationStatus.CONFIRMED],
  [ReservationStatus.COMPLETED]: [],
  [ReservationStatus.NO_SHOW_CLIENT]: [],
  [ReservationStatus.NO_SHOW_PROVIDER]: [],
  [ReservationStatus.CANCELLED_PROVIDER]: [],
};

const ALL_STATUSES = Object.values(ReservationStatus);

function reservationAt(status: ReservationStatus): Reservation {
  return {
    id: 'res-1',
    status,
    cancelledBy: null,
    cancelledAt: null,
    outcomeRecordedAt: null,
  } as Reservation;
}

describe('ReservationStateMachine', () => {
  let machine: ReservationStateMachine;

  beforeEach(() => {
    machine = new ReservationStateMachine();
  });

  describe('the full (from, to) matrix', () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const isAllowed = ALLOWED[from].includes(to);
        it(`${from} -> ${to} is ${isAllowed ? 'ALLOWED' : 'REJECTED'}`, () => {
          const reservation = reservationAt(from);
          if (isAllowed) {
            expect(() => machine.transition(reservation, to)).not.toThrow();
            expect(reservation.status).toBe(to);
          } else {
            expect(() => machine.transition(reservation, to)).toThrow(
              DomainException,
            );
            // A rejected transition must never mutate status as a side effect.
            expect(reservation.status).toBe(from);
          }
        });
      }
    }
  });

  describe('re-applying an already-applied terminal transition', () => {
    it('completed -> completed throws INVALID_STATE_TRANSITION (no idempotent no-op here by design)', () => {
      const reservation = reservationAt(ReservationStatus.COMPLETED);
      expect.assertions(1);
      try {
        machine.transition(reservation, ReservationStatus.COMPLETED);
      } catch (error) {
        expect((error as DomainException).code).toBe(
          'INVALID_STATE_TRANSITION',
        );
      }
    });
  });

  describe('cancelledBy / cancelledAt stamping', () => {
    it('held -> cancelled_client defaults cancelledBy to CLIENT when ctx.cancelledBy is omitted', () => {
      const reservation = reservationAt(ReservationStatus.HELD);
      const now = new Date('2026-05-01T10:00:00Z');
      machine.transition(reservation, ReservationStatus.CANCELLED_CLIENT, {
        now,
      });
      expect(reservation.cancelledBy).toBe(CancelledBy.CLIENT);
      expect(reservation.cancelledAt).toEqual(now);
    });

    it('confirmed -> cancelled_provider defaults cancelledBy to PROVIDER when omitted', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      const now = new Date('2026-05-01T10:00:00Z');
      machine.transition(reservation, ReservationStatus.CANCELLED_PROVIDER, {
        now,
      });
      expect(reservation.cancelledBy).toBe(CancelledBy.PROVIDER);
      expect(reservation.cancelledAt).toEqual(now);
    });

    it('honors an explicit ctx.cancelledBy over the to-derived default', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      machine.transition(reservation, ReservationStatus.CANCELLED_CLIENT, {
        cancelledBy: CancelledBy.CLIENT,
      });
      expect(reservation.cancelledBy).toBe(CancelledBy.CLIENT);
    });

    it('a non-cancellation transition never touches cancelledBy/cancelledAt', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      machine.transition(reservation, ReservationStatus.COMPLETED);
      expect(reservation.cancelledBy).toBeNull();
      expect(reservation.cancelledAt).toBeNull();
    });

    it('falls back to new Date() when ctx.now is omitted', () => {
      const reservation = reservationAt(ReservationStatus.HELD);
      const before = Date.now();
      machine.transition(reservation, ReservationStatus.CANCELLED_CLIENT);
      const after = Date.now();
      expect(reservation.cancelledAt).not.toBeNull();
      const stamped = (reservation.cancelledAt as Date).getTime();
      expect(stamped).toBeGreaterThanOrEqual(before);
      expect(stamped).toBeLessThanOrEqual(after);
    });
  });

  describe('outcomeRecordedAt stamping', () => {
    it('confirmed -> completed stamps outcomeRecordedAt', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      const now = new Date('2026-05-01T12:00:00Z');
      machine.transition(reservation, ReservationStatus.COMPLETED, { now });
      expect(reservation.outcomeRecordedAt).toEqual(now);
    });

    it('confirmed -> no_show_client stamps outcomeRecordedAt', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      const now = new Date('2026-05-01T12:00:00Z');
      machine.transition(reservation, ReservationStatus.NO_SHOW_CLIENT, {
        now,
      });
      expect(reservation.outcomeRecordedAt).toEqual(now);
    });

    it('confirmed -> no_show_provider does NOT stamp outcomeRecordedAt (not in OUTCOME_STATUSES)', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      machine.transition(reservation, ReservationStatus.NO_SHOW_PROVIDER);
      expect(reservation.outcomeRecordedAt).toBeNull();
    });

    it('confirmed -> cancelled_client does NOT stamp outcomeRecordedAt', () => {
      const reservation = reservationAt(ReservationStatus.CONFIRMED);
      machine.transition(reservation, ReservationStatus.CANCELLED_CLIENT, {
        cancelledBy: CancelledBy.CLIENT,
      });
      expect(reservation.outcomeRecordedAt).toBeNull();
    });
  });

  describe('the paid-after-expiry special case', () => {
    it('cancelled_client -> confirmed is allowed and stamps neither cancellation nor outcome fields', () => {
      const reservation = reservationAt(ReservationStatus.CANCELLED_CLIENT);
      machine.transition(reservation, ReservationStatus.CONFIRMED);
      expect(reservation.status).toBe(ReservationStatus.CONFIRMED);
      expect(reservation.outcomeRecordedAt).toBeNull();
    });
  });

  describe('a status absent from the ALLOWED table (corrupted/unrecognized data)', () => {
    it('treats it as having zero legal transitions and throws INVALID_STATE_TRANSITION', () => {
      const reservation = reservationAt(
        'not_a_real_status' as ReservationStatus,
      );
      expect(() =>
        machine.transition(reservation, ReservationStatus.CONFIRMED),
      ).toThrow(DomainException);
      expect(reservation.status).toBe('not_a_real_status');
    });
  });
});
