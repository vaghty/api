import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DateTime } from 'luxon';
import { ProviderSubscriptionRepository } from './repositories/provider-subscription.repository';
import { SubscriptionPlanRepository } from './repositories/subscription-plan.repository';
import { CreditsService } from './credits.service';
import { LedgerService } from '../ledger/ledger.service';
import { ProviderSubscription } from './entities/provider-subscription.entity';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  CreditEntryReason,
  CreditKind,
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  SubscriptionPlanCode,
  SubscriptionStatus,
} from '../../common/enums';

export type RenewalOutcome =
  'renewed' | 'insufficient_funds' | 'not_due' | 'plan_missing';

/**
 * Plan lifecycle, funded from the provider's own wallet.
 *
 * Charging the wallet rather than a card is the whole point, and it is only
 * possible because the ledger came first: a salon that earned 8M Rial this
 * fortnight pays for next month out of those earnings, with no card on file
 * and nothing for the platform to chase. A provider with an empty wallet
 * simply drops to free — never into debt, and never into a collections
 * conversation that would cost more than the plan.
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly subscriptions: ProviderSubscriptionRepository,
    private readonly plans: SubscriptionPlanRepository,
    private readonly credits: CreditsService,
    private readonly ledger: LedgerService,
    private readonly config: ConfigService,
  ) {}

  private get enabled(): boolean {
    return this.config.get<boolean>('features.subscriptions') === true;
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new DomainException('FEATURE_DISABLED');
    }
  }

  get(providerId: string): Promise<ProviderSubscription | null> {
    return this.subscriptions.findByProvider(providerId);
  }

  listPlans() {
    this.assertEnabled();
    return this.plans.listActive();
  }

  /**
   * Move a provider onto a plan, charging the first period immediately.
   *
   * Downgrading to free is always allowed and always free; upgrading has to
   * be paid for up front, because a plan granted before payment is a plan
   * that can be cancelled after the credits are spent.
   */
  async subscribe(
    providerId: string,
    planCode: SubscriptionPlanCode,
    now = new Date(),
  ): Promise<ProviderSubscription> {
    this.assertEnabled();
    const plan = await this.plans.findByCode(planCode);
    if (!plan || !plan.active) {
      throw new DomainException('NOT_FOUND');
    }

    const existing = await this.subscriptions.findByProvider(providerId);
    const periodEnd = DateTime.fromJSDate(now).plus({ months: 1 }).toJSDate();

    return this.dataSource.transaction(async (em) => {
      if (plan.monthlyPriceRial > 0) {
        await this.charge(providerId, plan.monthlyPriceRial, now, em);
      }

      const saved = await this.subscriptions.save(
        {
          ...(existing ? { id: existing.id } : {}),
          providerId,
          planCode,
          status: SubscriptionStatus.ACTIVE,
          periodStart: now,
          periodEnd,
          autoRenew: true,
          lastChargedRial: plan.monthlyPriceRial,
          lastRenewedAt: now,
          cancelledAt: null,
        },
        em,
      );

      await this.grantPeriodCredits(providerId, plan, saved.id, now, em);
      return saved;
    });
  }

  /** Stop auto-renewal. The current period is still honoured to its end. */
  async cancel(providerId: string): Promise<void> {
    this.assertEnabled();
    const existing = await this.subscriptions.findByProvider(providerId);
    if (!existing) {
      throw new DomainException('NOT_FOUND');
    }
    await this.subscriptions.update(existing.id, {
      autoRenew: false,
      cancelledAt: new Date(),
    });
  }

  /**
   * Renew one subscription. Returns why, rather than throwing, because the
   * sweep processes a batch and one salon's empty wallet must not stop the
   * rest from renewing.
   */
  async renew(
    subscription: ProviderSubscription,
    now = new Date(),
  ): Promise<RenewalOutcome> {
    if (subscription.periodEnd > now) {
      return 'not_due';
    }
    const plan = await this.plans.findByCode(subscription.planCode);
    if (!plan) {
      return 'plan_missing';
    }

    const periodStart = subscription.periodEnd;
    const periodEnd = DateTime.fromJSDate(periodStart)
      .plus({ months: 1 })
      .toJSDate();

    try {
      await this.dataSource.transaction(async (em) => {
        if (plan.monthlyPriceRial > 0) {
          await this.charge(
            subscription.providerId,
            plan.monthlyPriceRial,
            periodStart,
            em,
          );
        }
        await this.subscriptions.update(
          subscription.id,
          {
            periodStart,
            periodEnd,
            status: SubscriptionStatus.ACTIVE,
            lastChargedRial: plan.monthlyPriceRial,
            lastRenewedAt: now,
          },
          em,
        );
        await this.grantPeriodCredits(
          subscription.providerId,
          plan,
          subscription.id,
          periodStart,
          em,
        );
      });
      return 'renewed';
    } catch (error) {
      if (
        error instanceof DomainException &&
        error.code === 'INSUFFICIENT_WALLET_BALANCE'
      ) {
        // Drop to expired rather than accruing a debt. A salon that cannot
        // pay this month keeps its bookings and loses only the extras.
        await this.subscriptions.update(subscription.id, {
          status: SubscriptionStatus.EXPIRED,
        });
        this.logger.log(
          `Provider ${subscription.providerId} could not fund a ${subscription.planCode} ` +
            `renewal; dropped to free until they top up.`,
        );
        return 'insufficient_funds';
      }
      throw error;
    }
  }

  /** The nightly sweep: renew what is due, expire what asked not to renew. */
  async runRenewals(
    now = new Date(),
    limit = 200,
  ): Promise<Record<RenewalOutcome, number>> {
    const tally: Record<RenewalOutcome, number> = {
      renewed: 0,
      insufficient_funds: 0,
      not_due: 0,
      plan_missing: 0,
    };
    if (!this.enabled) {
      return tally;
    }

    for (const subscription of await this.subscriptions.findDueForRenewal(
      now,
      limit,
    )) {
      tally[await this.renew(subscription, now)] += 1;
    }

    for (const lapsed of await this.subscriptions.findLapsed(now, limit)) {
      await this.subscriptions.update(lapsed.id, {
        status: SubscriptionStatus.EXPIRED,
      });
    }
    return tally;
  }

  /**
   * Debit the provider's wallet into subscription revenue.
   *
   * The guarded debit is what refuses when the wallet is short — the same
   * mechanism that protects every other movement, rather than a balance
   * check that another transaction could invalidate between read and write.
   */
  private async charge(
    providerId: string,
    amountRial: number,
    occurredAt: Date,
    em: Parameters<LedgerService['post']>[1],
  ): Promise<void> {
    await this.ledger.post(
      {
        kind: LedgerTransactionKind.SUBSCRIPTION_CHARGE,
        idempotencyKey: `subscription:${providerId}:${occurredAt.toISOString().slice(0, 10)}`,
        description: `subscription charge for provider ${providerId}`,
        legs: [
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: providerId,
            amountRial,
          },
          {
            kind: LedgerAccountKind.REVENUE_SUBSCRIPTION,
            ownerType: LedgerOwnerType.PLATFORM,
            ownerId: null,
            amountRial: -amountRial,
          },
        ],
      },
      em,
    );
  }

  private async grantPeriodCredits(
    providerId: string,
    plan: { smsCreditsPerPeriod: number; visibilityCreditsPerPeriod: number },
    subscriptionId: string,
    periodStart: Date,
    em: Parameters<LedgerService['post']>[1],
  ): Promise<void> {
    const period = periodStart.toISOString().slice(0, 10);
    await this.credits.grant({
      providerId,
      kind: CreditKind.SMS,
      amount: plan.smsCreditsPerPeriod,
      reason: CreditEntryReason.PLAN_GRANT,
      idempotencyKey: `plan-sms:${subscriptionId}:${period}`,
      em,
    });
    await this.credits.grant({
      providerId,
      kind: CreditKind.VISIBILITY,
      amount: plan.visibilityCreditsPerPeriod,
      reason: CreditEntryReason.PLAN_GRANT,
      idempotencyKey: `plan-vis:${subscriptionId}:${period}`,
      em,
    });
  }
}
