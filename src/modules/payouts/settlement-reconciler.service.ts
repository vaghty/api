import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  PAYOUT_GATEWAY,
  PayoutPort,
} from '../../common/interfaces/payout.port';
import { LedgerService } from '../ledger/ledger.service';
import { PayoutRepository } from './repositories/payout.repository';
import { VandarSettlementRepository } from './repositories/vandar-settlement.repository';
import { VandarSettlement } from './entities/vandar-settlement.entity';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  VandarSettlementStatus,
} from '../../common/enums';

/**
 * Establishes what actually happened to each transfer, and makes the ledger
 * agree with it.
 *
 * Polling is the authoritative mechanism, not the webhook. Vandar documents
 * no payload schema and no signature for their callback, so it is treated as
 * an unauthenticated hint that something may have changed; the truth always
 * comes from asking them directly (docs/vandar.md §5.4).
 *
 * The outcome that matters most is RETURNED. A bank rejection means the money
 * never left, so the provider is still owed it — and if the ledger were not
 * corrected, their balance would stay at zero while their bank account stayed
 * empty. Reversal re-credits them so the next run tries again.
 */
@Injectable()
export class SettlementReconcilerService {
  private readonly logger = new Logger(SettlementReconcilerService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly settlements: VandarSettlementRepository,
    private readonly payouts: PayoutRepository,
    @Optional()
    @Inject(PAYOUT_GATEWAY)
    private readonly gateway: PayoutPort | null,
  ) {}

  /** Ask Vandar about everything still in flight, then act on what changed. */
  async pollPending(limit = 50): Promise<{ polled: number; resolved: number }> {
    if (!this.gateway) {
      return { polled: 0, resolved: 0 };
    }
    const pending = await this.settlements.findAwaitingPoll(limit);
    let resolved = 0;

    for (const settlement of pending) {
      const snapshot = await this.gateway.inquire(settlement.trackId);
      await this.settlements.update(settlement.id, {
        lastPolledAt: new Date(),
      });
      if (!snapshot) {
        continue;
      }

      const status = this.toStatus(snapshot.state);
      if (status === VandarSettlementStatus.PENDING) {
        continue;
      }

      await this.settlements.update(settlement.id, {
        status,
        wageRial: snapshot.wageRial,
        receiptUrl: snapshot.receiptUrl,
        gatewaySettlementId: snapshot.gatewayId,
      });
      await this.applyOutcome({
        ...settlement,
        status,
        wageRial: snapshot.wageRial,
      });
      resolved += 1;
    }

    return { polled: pending.length, resolved };
  }

  /**
   * Reflect a terminal settlement in the ledger. Idempotent through both the
   * `reconciledAt` stamp and the ledger's own idempotency key, because a
   * webhook and a poll can easily arrive at the same conclusion at once.
   */
  async applyOutcome(settlement: VandarSettlement): Promise<void> {
    if (settlement.reconciledAt) {
      return;
    }

    if (settlement.status === VandarSettlementStatus.DONE) {
      await this.recordCompletion(settlement);
    } else if (
      settlement.status === VandarSettlementStatus.RETURNED ||
      settlement.status === VandarSettlementStatus.CANCELED
    ) {
      await this.reverse(settlement);
    } else {
      return;
    }

    await this.settlements.update(settlement.id, { reconciledAt: new Date() });
  }

  /**
   * The money left. Only the gateway's fee still needs recording — the
   * transfer itself was already posted when the payout was created, because
   * that is when the cash was committed.
   */
  private async recordCompletion(settlement: VandarSettlement): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      await this.payouts.markPaid(settlement.payoutId, em);
      if (settlement.wageRial > 0) {
        await this.ledger.post(
          {
            kind: LedgerTransactionKind.PAYOUT,
            idempotencyKey: `payout-wage:${settlement.payoutId}`,
            payoutId: settlement.payoutId,
            description: `settlement fee for payout ${settlement.payoutId}`,
            legs: [
              {
                kind: LedgerAccountKind.EXPENSE_SETTLEMENT_WAGE,
                ownerType: LedgerOwnerType.PLATFORM,
                ownerId: null,
                amountRial: settlement.wageRial,
              },
              {
                kind: LedgerAccountKind.CASH_VANDAR,
                ownerType: LedgerOwnerType.PLATFORM,
                ownerId: null,
                amountRial: -settlement.wageRial,
              },
            ],
          },
          em,
        );
      }
    });
    this.logger.log(`Payout ${settlement.payoutId} completed at the bank.`);
  }

  /**
   * The bank refused it. Put the money back where it was: the provider is
   * still owed it, and leaving their balance at zero would quietly strand
   * their earnings.
   */
  private async reverse(settlement: VandarSettlement): Promise<void> {
    const payout = await this.payouts.findByIdWithLineItems(
      settlement.payoutId,
    );
    if (!payout) {
      this.logger.error(
        `Cannot reverse settlement ${settlement.trackId}: payout is missing.`,
      );
      return;
    }

    await this.dataSource.transaction(async (em) => {
      await this.ledger.post(
        {
          kind: LedgerTransactionKind.PAYOUT_REVERSAL,
          idempotencyKey: `payout-reversal:${settlement.payoutId}`,
          payoutId: settlement.payoutId,
          description: `bank returned payout ${settlement.payoutId}`,
          legs: [
            {
              kind: LedgerAccountKind.CASH_VANDAR,
              ownerType: LedgerOwnerType.PLATFORM,
              ownerId: null,
              amountRial: settlement.amountRial,
            },
            {
              kind: LedgerAccountKind.PROVIDER_WALLET,
              ownerType: LedgerOwnerType.PROVIDER,
              ownerId: payout.providerId,
              amountRial: -settlement.amountRial,
            },
          ],
        },
        em,
      );
    });

    this.logger.warn(
      `Payout ${settlement.payoutId} was ${settlement.status}; provider ${payout.providerId} re-credited.`,
    );
  }

  private toStatus(state: string): VandarSettlementStatus {
    switch (state) {
      case 'done':
        return VandarSettlementStatus.DONE;
      case 'canceled':
        return VandarSettlementStatus.CANCELED;
      case 'returned':
        return VandarSettlementStatus.RETURNED;
      default:
        return VandarSettlementStatus.PENDING;
    }
  }
}
