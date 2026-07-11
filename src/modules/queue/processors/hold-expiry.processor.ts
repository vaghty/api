import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { DataSource } from 'typeorm';
import { QUEUES } from '../queue.constants';
import { ReservationRepository } from '../../reservations/repositories/reservation.repository';
import { ReservationStateMachine } from '../../reservations/reservation-state.machine';
import { SlotLockService } from '../../reservations/slot-lock.service';
import { CancelledBy, ReservationStatus } from '../../../common/enums';

interface HoldExpiryJobData {
  reservationId: string;
}

/**
 * Expires a stale, unpaid hold. Jobs are at-least-once and delayed jobs race
 * against real user actions by nature, so the ONLY source of truth this
 * checks is the reservation's current status under a row lock — if payment
 * already confirmed it (or it was already released/cancelled), this is a
 * silent no-op, never an error.
 */
@Processor(QUEUES.HOLD_EXPIRY)
export class HoldExpiryProcessor extends WorkerHost {
  private readonly logger = new Logger(HoldExpiryProcessor.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reservationRepository: ReservationRepository,
    private readonly stateMachine: ReservationStateMachine,
    private readonly slotLock: SlotLockService,
  ) {
    super();
  }

  async process(job: Job<HoldExpiryJobData>): Promise<void> {
    const { reservationId } = job.data;

    const expired = await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(
        reservationId,
        em,
      );
      if (!reservation || reservation.status !== ReservationStatus.HELD) {
        // Payment won the race (now confirmed), or the hold was already
        // released/cancelled by the client — the expected common case.
        return null;
      }
      this.stateMachine.transition(
        reservation,
        ReservationStatus.CANCELLED_CLIENT,
        { cancelledBy: CancelledBy.CLIENT },
      );
      return this.reservationRepository.save(reservation, em);
    });

    if (!expired) {
      return;
    }

    // Redis lock release happens after the DB commit, and outside the
    // transaction on purpose — Redis isn't part of the Postgres transaction,
    // so there is nothing to roll back here even if this step were to fail.
    await this.slotLock.release(
      expired.providerId,
      expired.startTime,
      expired.id,
    );
    this.logger.log(
      `Hold expired for reservation ${reservationId}; slot released.`,
    );
  }
}
