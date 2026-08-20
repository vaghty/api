import { Body, Controller, Logger, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PaymentCallbackThrottlerGuard } from '../../common/guards/payment-callback-throttler.guard';
import { VandarWebhookEventRepository } from './repositories/vandar-webhook-event.repository';
import { SettlementReconcilerService } from './settlement-reconciler.service';
import { VandarSettlementRepository } from './repositories/vandar-settlement.repository';

/**
 * Vandar's settlement callback.
 *
 * Treated as an anonymous stranger claiming something changed, because that
 * is exactly what it is: Vandar documents no payload schema and no signature
 * scheme for this endpoint (docs/vandar.md §5.4). So this handler does three
 * things and nothing else — store the body verbatim, try to spot a track id
 * in it, and go ask Vandar directly.
 *
 * **No money ever moves on the strength of what this payload says.** An
 * unauthenticated endpoint that could mark a payout complete would be a way
 * for anyone on the internet to falsify a bank transfer.
 */
@ApiTags('payments')
@Controller('payments/webhooks/vandar')
export class VandarWebhookController {
  private readonly logger = new Logger(VandarWebhookController.name);

  constructor(
    private readonly events: VandarWebhookEventRepository,
    private readonly settlements: VandarSettlementRepository,
    private readonly reconciler: SettlementReconcilerService,
  ) {}

  @Post('settlement')
  @UseGuards(PaymentCallbackThrottlerGuard)
  @SkipThrottle({ default: true, public: true, api: true })
  @ApiOperation({
    summary:
      'Vandar settlement status hint. Logged and used only to trigger a poll.',
  })
  async settlement(
    @Body() body: Record<string, unknown>,
  ): Promise<{ received: true }> {
    const trackId = extractTrackId(body);
    const event = await this.events.record(body ?? {}, trackId);

    // Confirm the id names something of ours before acting on it. An
    // unrecognised track id is logged and ignored rather than treated as an
    // error — we cannot tell a stray callback from a malicious one, and
    // neither deserves a reaction beyond a record.
    if (trackId) {
      const known = await this.settlements.findByTrackId(trackId);
      if (known) {
        // Polls the authoritative endpoint; the payload itself is never read
        // for a status.
        await this.reconciler.pollPending(1);
      } else {
        this.logger.warn(
          `Vandar webhook referenced an unknown track id; ignoring.`,
        );
      }
    }

    await this.events.markProcessed(event.id);
    // Always 200: retrying us cannot help, and a non-2xx would just make
    // Vandar redeliver a message we have already stored.
    return { received: true };
  }
}

/**
 * Best-effort track-id extraction. The shape is undocumented, so several
 * plausible spellings are tried rather than one being assumed correct.
 */
function extractTrackId(body: Record<string, unknown>): string | null {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const candidates = [
    body.track_id,
    body.trackId,
    (body.data as Record<string, unknown> | undefined)?.track_id,
    (body.settlement as Record<string, unknown> | undefined)?.track_id,
  ];
  const found = candidates.find((value) => typeof value === 'string');
  return typeof found === 'string' ? found : null;
}
