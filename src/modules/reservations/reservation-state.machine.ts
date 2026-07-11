import { Injectable } from '@nestjs/common';
import { Reservation } from './entities/reservation.entity';
import { DomainException } from '../../common/exceptions/domain.exception';
import { CancelledBy, ReservationStatus } from '../../common/enums';

/** Extra facts a transition needs beyond "which status" — never required for every edge. */
export interface TransitionContext {
  /** Required for the two cancellation targets; defaulted from `to` if omitted. */
  cancelledBy?: CancelledBy;
  /** Injected clock — never `Date.now()` inside domain logic (docs/roadmap.md §C.2), so this stays unit-testable. */
  now?: Date;
}

/**
 * Every legal reservation status transition, in one table. ANY status
 * mutation anywhere in the codebase must go through `transition()` — an
 * ad-hoc `reservation.status = X` assignment is a bug by definition (grep for
 * it in review). Centralizing this is what makes the side fields
 * (`cancelledBy`/`cancelledAt`/`outcomeRecordedAt`) impossible to set
 * inconsistently with the status that supposedly caused them.
 *
 *   held             → confirmed            (verified payment)
 *   held             → cancelled_client     (hold expiry, or early client release)
 *   confirmed        → completed            (provider outcome, or the outcome-default job)
 *   confirmed        → no_show_client       (provider outcome)
 *   confirmed        → no_show_provider     (client self-report)
 *   confirmed        → cancelled_client     (client cancel/reschedule — window-checked by the SERVICE, not here)
 *   confirmed        → cancelled_provider   (provider cancel, anytime)
 *   cancelled_client → confirmed            (ONE special case: gateway verify succeeded after the hold
 *                                            had already expired — Phase 12.5's paid-after-expiry re-confirm)
 *
 * Pure and dependency-free on purpose: no TypeORM, no HTTP, no queue —
 * exercised directly by the hold-expiry and outcome-default queue processors
 * today, and by every reservation-mutating endpoint once Phase 11 lands.
 */
@Injectable()
export class ReservationStateMachine {
  private static readonly ALLOWED: Record<
    ReservationStatus,
    ReservationStatus[]
  > = {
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

  /** Statuses that represent a recorded visit outcome — see the entity's own `outcomeRecordedAt` doc comment. */
  private static readonly OUTCOME_STATUSES = new Set<ReservationStatus>([
    ReservationStatus.COMPLETED,
    ReservationStatus.NO_SHOW_CLIENT,
  ]);

  /**
   * Mutates `reservation` in place (status + whichever side fields the
   * transition implies) and returns it for convenient chaining into a
   * repository `save()`. Throws `INVALID_STATE_TRANSITION` for anything not
   * in the table above — including re-applying an already-applied terminal
   * transition, which is intentional: callers that need idempotent no-ops
   * (the queue processors) check the current status themselves *before*
   * calling `transition()`, rather than relying on this method to swallow it.
   */
  transition(
    reservation: Reservation,
    to: ReservationStatus,
    ctx: TransitionContext = {},
  ): Reservation {
    const allowed = ReservationStateMachine.ALLOWED[reservation.status] ?? [];
    if (!allowed.includes(to)) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }

    const now = ctx.now ?? new Date();
    reservation.status = to;

    if (
      to === ReservationStatus.CANCELLED_CLIENT ||
      to === ReservationStatus.CANCELLED_PROVIDER
    ) {
      reservation.cancelledBy =
        ctx.cancelledBy ??
        (to === ReservationStatus.CANCELLED_CLIENT
          ? CancelledBy.CLIENT
          : CancelledBy.PROVIDER);
      reservation.cancelledAt = now;
    }

    if (ReservationStateMachine.OUTCOME_STATUSES.has(to)) {
      reservation.outcomeRecordedAt = now;
    }

    return reservation;
  }
}
