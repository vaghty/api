import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderSubscriptionRepository } from './repositories/provider-subscription.repository';
import { SubscriptionPlanRepository } from './repositories/subscription-plan.repository';
import { SubscriptionPlanCode, SubscriptionStatus } from '../../common/enums';

/**
 * Named capabilities a provider's plan grants.
 *
 * Everything asks this service; nothing anywhere tests a plan code directly.
 * The moment a feature writes `if (plan === 'pro')`, repricing a tier means
 * hunting those conditionals through the codebase and missing one — so the
 * plan → capability mapping lives in data, and this is the only reader.
 */
export const ENTITLEMENTS = {
  /** Provider may run paid visibility placements. */
  VISIBILITY_PLACEMENTS: 'visibility_placements',
  /** Provider may use bulk marketing SMS beyond transactional messages. */
  MARKETING_SMS: 'marketing_sms',
  /** Provider sees the analytics dashboard. */
  ADVANCED_ANALYTICS: 'advanced_analytics',
  /** Number of staff calendars — a capacity limit, never a per-seat charge. */
  STAFF_CALENDARS: 'staff_calendars',
} as const;

export type EntitlementKey = (typeof ENTITLEMENTS)[keyof typeof ENTITLEMENTS];

@Injectable()
export class EntitlementsService {
  constructor(
    private readonly subscriptions: ProviderSubscriptionRepository,
    private readonly plans: SubscriptionPlanRepository,
    private readonly config: ConfigService,
  ) {}

  /**
   * With subscriptions flagged off, every provider gets everything.
   *
   * This is the deliberate shape of a dark-shipped revenue line: the code is
   * live and tested, but until the flag flips nobody loses a capability they
   * have today. The alternative — enforcing limits while the flag is off —
   * would silently degrade production the moment this deploys.
   */
  private get enforced(): boolean {
    return this.config.get<boolean>('features.subscriptions') === true;
  }

  async has(providerId: string, key: EntitlementKey): Promise<boolean> {
    if (!this.enforced) {
      return true;
    }
    const value = await this.resolve(providerId, key);
    return value === true || (typeof value === 'number' && value > 0);
  }

  /** Numeric entitlements (staff calendars). Infinity while unenforced. */
  async limit(providerId: string, key: EntitlementKey): Promise<number> {
    if (!this.enforced) {
      return Number.POSITIVE_INFINITY;
    }
    const value = await this.resolve(providerId, key);
    return typeof value === 'number' ? value : value === true ? 1 : 0;
  }

  /** The plan actually in force, accounting for a lapsed period. */
  async effectivePlanCode(providerId: string): Promise<SubscriptionPlanCode> {
    const subscription = await this.subscriptions.findByProvider(providerId);
    if (!subscription) {
      return SubscriptionPlanCode.FREE;
    }
    const live =
      subscription.status === SubscriptionStatus.ACTIVE ||
      subscription.status === SubscriptionStatus.TRIALING;
    // An expired period falls back to free rather than keeping paid
    // capabilities alive until a sweep happens to notice.
    return live && subscription.periodEnd > new Date()
      ? subscription.planCode
      : SubscriptionPlanCode.FREE;
  }

  private async resolve(
    providerId: string,
    key: EntitlementKey,
  ): Promise<boolean | number | undefined> {
    const code = await this.effectivePlanCode(providerId);
    const plan = await this.plans.findByCode(code);
    return plan?.entitlements?.[key];
  }
}
