import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { QUEUES } from '../queue.constants';
import { VandarTokenService } from '../../payments/vandar/vandar-token.service';

/**
 * Keeps the Vandar Bearer pair alive on a schedule.
 *
 * Without this, rotation only happens when something needs a token — which
 * is fine right up until a quiet stretch. Vandar's refresh token dies after
 * 10 days, and once it does there is no API recovery at all: a human has to
 * reissue from the dashboard while payouts and refunds stay down. A long
 * weekend with no settlements is enough to get uncomfortably close, so the
 * rotation is driven by the clock rather than by traffic.
 *
 * Deliberately does not throw. A failed tick must not poison the repeatable
 * schedule or mark the job permanently failed — the next tick retries, and
 * anything worse than a blip surfaces through the health endpoint's
 * refresh-token countdown.
 */
@Processor(QUEUES.VANDAR_TOKEN)
export class VandarTokenProcessor extends WorkerHost {
  private readonly logger = new Logger(VandarTokenProcessor.name);

  constructor(private readonly tokens: VandarTokenService) {
    super();
  }

  async process(): Promise<void> {
    const result = await this.tokens.ensureFresh();
    switch (result.outcome) {
      case 'rotated':
        this.logger.log(
          `Vandar token rotated (rotation #${result.rotationCount}); ` +
            `next access expiry in ~${result.hoursUntilAccessExpiry}h.`,
        );
        return;
      case 'not_due':
        this.logger.debug(
          `Vandar token still fresh for ~${result.hoursUntilAccessExpiry}h; no rotation needed.`,
        );
        return;
      default:
        // Already logged with its cause by the service. Escalation is the
        // health check's job, not a thrown error here.
        this.logger.warn('Vandar token refresh tick did not succeed.');
    }
  }
}
