import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { DataSource } from 'typeorm';
import { QUEUES } from '../queue.constants';
import { ReservationRepository } from '../../reservations/repositories/reservation.repository';
import { ReservationStateMachine } from '../../reservations/reservation-state.machine';
import { ReservationStatus } from '../../../common/enums';

interface OutcomeDefaultJobData {
  reservationId: string;
}

/**
 * docs/uranium.md §6: if the provider never records an outcome within the
 * response window, the reservation defaults to `completed` rather than
 * being left in limbo (silence must not let a bad-faith provider avoid ever
 * being paid OR avoid ever having a no-show counted against them — it
 * defaults toward "the visit happened", the neutral assumption).
 */
@Processor(QUEUES.OUTCOME_DEFAULT)
export class OutcomeDefaultProcessor extends WorkerHost {
  private readonly logger = new Logger(OutcomeDefaultProcessor.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reservationRepository: ReservationRepository,
    private readonly stateMachine: ReservationStateMachine,
  ) {
    super();
  }

  async process(job: Job<OutcomeDefaultJobData>): Promise<void> {
    const { reservationId } = job.data;

    await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(
        reservationId,
        em,
      );
      if (!reservation || reservation.status !== ReservationStatus.CONFIRMED) {
        // Provider already recorded an outcome, or the reservation was
        // cancelled — nothing to default.
        return;
      }
      if (reservation.endTime.getTime() > Date.now()) {
        // Defensive only: the producer computes this job's delay from
        // endTime + the outcome window, so this should never actually be
        // reachable — but a job's timing is never the sole source of truth
        // for a business rule.
        return;
      }
      this.stateMachine.transition(reservation, ReservationStatus.COMPLETED);
      await this.reservationRepository.save(reservation, em);
      this.logger.log(
        `Reservation ${reservationId} defaulted to completed (no provider outcome recorded).`,
      );
    });
  }
}
