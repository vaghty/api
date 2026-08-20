import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { DataSource } from 'typeorm';
import { QUEUES } from '../queue.constants';
import { ReservationRepository } from '../../reservations/repositories/reservation.repository';
import { DisputeRepository } from '../../reservations/repositories/dispute.repository';
import { SettlementService } from '../../reservations/settlement.service';
import { DisputeStatus, ReservationStatus } from '../../../common/enums';

interface EscrowReleaseJobData {
  reservationId: string;
}

/**
 * Hands a booking's escrow to the provider once the dispute window closes.
 *
 * Everything here is a re-check rather than a trust of the job payload. The
 * job was scheduled hours earlier and a lot can have happened since: the
 * booking may have been cancelled, a dispute may have been filed, or another
 * path may have settled it already. State is truth; the job is only a timer.
 */
@Processor(QUEUES.ESCROW_RELEASE)
export class EscrowReleaseProcessor extends WorkerHost {
  private readonly logger = new Logger(EscrowReleaseProcessor.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reservations: ReservationRepository,
    private readonly disputes: DisputeRepository,
    private readonly settlement: SettlementService,
  ) {
    super();
  }

  async process(job: Job<EscrowReleaseJobData>): Promise<void> {
    const { reservationId } = job.data;

    await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservations.lockById(reservationId, em);
      if (!reservation) {
        return;
      }

      // Only the two outcomes that pay the provider release this way. A
      // cancellation or provider fault settled itself immediately, because
      // making a client wait out a dispute window for their own refund would
      // be punishing them for someone else's decision.
      const payable =
        reservation.status === ReservationStatus.COMPLETED ||
        reservation.status === ReservationStatus.NO_SHOW_CLIENT;
      if (!payable) {
        this.logger.debug(
          `Escrow release skipped for ${reservationId}: status is ${reservation.status}.`,
        );
        return;
      }

      // A dispute filed during the window stops the release. Resolution is
      // what restarts it — the admin decides whose money it is.
      const dispute = await this.disputes.findByReservationId(reservationId);
      if (dispute && dispute.status === DisputeStatus.OPEN) {
        this.logger.log(
          `Escrow release held for ${reservationId}: an open dispute is pending.`,
        );
        return;
      }

      const settled = await this.settlement.settle(
        reservation,
        reservation.status === ReservationStatus.COMPLETED
          ? 'completed'
          : 'no_show_client',
        new Date(),
        em,
      );
      if (settled) {
        this.logger.log(`Escrow released for reservation ${reservationId}.`);
      }
    });
  }
}
