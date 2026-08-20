import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  PAYOUT_GATEWAY,
  PayoutPort,
} from '../../common/interfaces/payout.port';
import { LedgerService } from '../ledger/ledger.service';
import { LedgerAccountRepository } from '../ledger/repositories/ledger-account.repository';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { PayoutRepository } from './repositories/payout.repository';
import { ProviderPayoutAccountRepository } from './repositories/provider-payout-account.repository';
import { VandarSettlementRepository } from './repositories/vandar-settlement.repository';
import { VandarSettlement } from './entities/vandar-settlement.entity';
import { applyBasisPoints } from '../../common/utils/basis-points.util';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  PlatformSettingKey,
  VandarSettlementStatus,
} from '../../common/enums';

export interface PayoutRunResult {
  readonly considered: number;
  readonly submitted: number;
  readonly skipped: Array<{ providerId: string; reason: string }>;
}

/**
 * Moves a provider's earned balance to their bank account.
 *
 * Rewritten around **wallet balances** rather than reservation aggregation.
 * The old run summed payable reservations, which was both wrong (it used the
 * full service price rather than the settled provider share) and
 * unreachable — it filtered on a column nothing ever wrote, so it found zero
 * rows on every scheduled run and paid nobody, silently, for months
 * (docs/api-gap.md §2.1 A). A wallet balance already accounts for settled
 * bookings, compensation charges and reversed payouts; re-deriving it would
 * only be a second answer that can disagree with the first.
 *
 * The transfer itself is a two-phase operation on purpose. The ledger entry
 * and the payout row commit in one database transaction; the gateway call
 * happens after it, and its outcome is recorded separately. A network call
 * inside the transaction would hold row locks for as long as Vandar felt
 * like taking, and a crash mid-call must leave a record that a poller can
 * resolve rather than an ambiguity.
 */
@Injectable()
export class PayoutExecutionService {
  private readonly logger = new Logger(PayoutExecutionService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly accounts: LedgerAccountRepository,
    private readonly payoutAccounts: ProviderPayoutAccountRepository,
    private readonly payouts: PayoutRepository,
    private readonly settlements: VandarSettlementRepository,
    private readonly settings: PlatformSettingsService,
    // Null under any gateway that cannot pay out (mock, Zarinpal). Absent
    // rather than stubbed, so the failure is "not configured" at the top of
    // the run instead of a confusing error at the bank.
    @Optional()
    @Inject(PAYOUT_GATEWAY)
    private readonly gateway: PayoutPort | null,
  ) {}

  /**
   * Pay every provider we owe. Safe to run repeatedly: a provider mid-payout
   * has a zero balance, so a second run simply does not see them.
   */
  async runPayouts(options: { limit?: number } = {}): Promise<PayoutRunResult> {
    const skipped: Array<{ providerId: string; reason: string }> = [];
    if (!this.gateway) {
      this.logger.warn('Payout run skipped: the bound gateway cannot pay out.');
      return { considered: 0, submitted: 0, skipped };
    }

    const owed = await this.accounts.findWithPositiveBalance(
      LedgerAccountKind.PROVIDER_WALLET,
      options.limit ?? 100,
    );
    let submitted = 0;

    for (const wallet of owed) {
      const providerId = wallet.ownerId;
      if (!providerId) {
        continue;
      }
      const account = await this.payoutAccounts.findByProvider(providerId);
      if (!account) {
        skipped.push({ providerId, reason: 'no payout account' });
        continue;
      }
      if (!account.verifiedAt) {
        // Never send money to an unverified IBAN. A typo here is not
        // recoverable by asking nicely.
        skipped.push({ providerId, reason: 'payout account not verified' });
        continue;
      }

      try {
        await this.payProvider(providerId, wallet.balanceRial, account.iban);
        submitted += 1;
      } catch (error) {
        // One provider's failure must not abandon everyone else's payout.
        this.logger.error(
          `Payout failed for provider ${providerId}: ${(error as Error).message}`,
        );
        skipped.push({ providerId, reason: (error as Error).message });
      }
    }

    this.logger.log(
      `Payout run: ${owed.length} owed, ${submitted} submitted, ${skipped.length} skipped.`,
    );
    return { considered: owed.length, submitted, skipped };
  }

  /**
   * Debit the wallet, record the payout, then ask the gateway to move it.
   *
   * The instant-settlement fee is charged to the provider, not absorbed:
   * bypassing the batch window is a paid convenience (Booksy's model, cited
   * in docs/سند-مدل-درآمدی-Vaghty.md §4.4), so the fee comes out of the
   * amount they receive.
   */
  private async payProvider(
    providerId: string,
    balanceRial: number,
    iban: string,
  ): Promise<void> {
    const snapshot = await this.settings.getSnapshot();
    // Instant settlement is opt-in per provider; until that preference
    // exists, every payout takes the free batched route.
    const instant = false;
    const feeRial = instant
      ? applyBasisPoints(
          balanceRial,
          snapshot[PlatformSettingKey.INSTANT_SETTLEMENT_FEE_BP],
        )
      : 0;
    const transferRial = balanceRial - feeRial;

    const { payout, settlement } = await this.dataSource.transaction(
      async (em) => {
        const created = await this.payouts.insertForWalletDrain(
          { providerId, totalAmountRial: transferRial },
          em,
        );

        await this.ledger.post(
          {
            kind: LedgerTransactionKind.PAYOUT,
            // Our payout id is also Vandar's idempotency key, so one payout
            // can only ever produce one real transfer.
            idempotencyKey: `payout:${created.id}`,
            payoutId: created.id,
            description: `payout to provider ${providerId}`,
            legs: [
              {
                kind: LedgerAccountKind.PROVIDER_WALLET,
                ownerType: LedgerOwnerType.PROVIDER,
                ownerId: providerId,
                amountRial: balanceRial,
              },
              {
                kind: LedgerAccountKind.CASH_VANDAR,
                ownerType: LedgerOwnerType.PLATFORM,
                ownerId: null,
                amountRial: -transferRial,
              },
              ...(feeRial > 0
                ? [
                    {
                      kind: LedgerAccountKind.REVENUE_INSTANT_SETTLEMENT,
                      ownerType: LedgerOwnerType.PLATFORM,
                      ownerId: null,
                      amountRial: -feeRial,
                    },
                  ]
                : []),
            ],
          },
          em,
        );

        const mirror = await this.settlements.insert(
          {
            payoutId: created.id,
            trackId: created.id,
            amountRial: transferRial,
            isInstant: instant,
          },
          em,
        );
        return { payout: created, settlement: mirror };
      },
    );

    // Outside the transaction, deliberately: see the class comment.
    await this.submitToGateway(settlement, iban, payout.id);
  }

  private async submitToGateway(
    settlement: VandarSettlement,
    iban: string,
    payoutId: string,
  ): Promise<void> {
    if (!this.gateway) {
      return;
    }
    const result = await this.gateway.submit({
      amountRial: settlement.amountRial,
      iban,
      trackId: settlement.trackId,
      instant: settlement.isInstant,
      description: `Vaghty payout ${payoutId}`,
    });

    if (result.status === 'rejected') {
      // Left PENDING rather than marked failed: a rejection may be
      // transient, and the poller will establish the truth from Vandar
      // rather than from this one response.
      this.logger.error(
        `Vandar rejected settlement ${settlement.trackId}: ${result.code} ${result.reason}`,
      );
      return;
    }

    await this.settlements.update(settlement.id, {
      gatewaySettlementId: result.snapshot.gatewayId,
      status: this.toStatus(result.snapshot.state),
      wageRial: result.snapshot.wageRial,
      receiptUrl: result.snapshot.receiptUrl,
      lastPolledAt: new Date(),
    });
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
