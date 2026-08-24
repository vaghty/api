import { ApiProperty } from '@nestjs/swagger';
import {
  SubscriptionPlanCode,
  SubscriptionStatus,
} from '../../../common/enums';
import { SubscriptionPlan } from '../entities/subscription-plan.entity';
import { ProviderSubscription } from '../entities/provider-subscription.entity';

/**
 * GET /providers/me/subscription — the provider's current plan.
 *
 * Declared rather than returned as an object literal for the same reason the
 * finance reports are: an inline shape reaches OpenAPI as a bare `object`,
 * the generated client has no type for it, and the app is pushed into
 * hand-writing an interface beside the generated file — the practice that
 * produced the Generation-2 drift in the first place.
 *
 * A provider with no subscription row is on `free`, not in an error state:
 * every provider has a plan, and «no row» is how the default is stored.
 */
export class SubscriptionResponse {
  @ApiProperty({ enum: SubscriptionPlanCode })
  planCode: string;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: [...Object.values(SubscriptionStatus), null],
    description: 'Null for a provider who has never subscribed to anything.',
  })
  status: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description:
      'When the paid period ends. A cancelled subscription keeps this date ' +
      '— the period is honoured to its end, only auto-renewal stops.',
  })
  periodEnd: string | null;

  @ApiProperty() autoRenew: boolean;

  static fromEntity(
    subscription: ProviderSubscription | null,
  ): SubscriptionResponse {
    return {
      planCode: subscription?.planCode ?? SubscriptionPlanCode.FREE,
      status: subscription?.status ?? null,
      periodEnd: subscription?.periodEnd?.toISOString() ?? null,
      autoRenew: subscription?.autoRenew ?? false,
    };
  }
}

/** One plan a provider may move onto. */
export class SubscriptionPlanResponse {
  @ApiProperty({ enum: SubscriptionPlanCode }) code: string;

  @ApiProperty() nameEn: string;

  @ApiProperty({ description: 'The name actually rendered in the panel.' })
  nameFa: string;

  @ApiProperty() monthlyPriceRial: number;

  @ApiProperty({ description: 'SMS credits granted at the start of each period.' })
  smsCreditsPerPeriod: number;

  @ApiProperty({ description: 'Visibility credits granted each period.' })
  visibilityCreditsPerPeriod: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Per-plan feature switches and limits, as stored. Open-ended on ' +
      'purpose: a new entitlement is a row, not a migration.',
  })
  entitlements: Record<string, boolean | number>;

  static fromEntity(plan: SubscriptionPlan): SubscriptionPlanResponse {
    return {
      code: plan.code,
      nameEn: plan.nameEn,
      nameFa: plan.nameFa,
      monthlyPriceRial: plan.monthlyPriceRial,
      smsCreditsPerPeriod: plan.smsCreditsPerPeriod,
      visibilityCreditsPerPeriod: plan.visibilityCreditsPerPeriod,
      entitlements: plan.entitlements,
    };
  }
}

/** The plan list, wrapped so the response can gain fields without a break. */
export class SubscriptionPlansResponse {
  @ApiProperty({ type: [SubscriptionPlanResponse] })
  plans: SubscriptionPlanResponse[];
}

/** POST /providers/me/subscription — what the provider just moved onto. */
export class SubscribeResponse {
  @ApiProperty({ enum: SubscriptionPlanCode }) planCode: string;

  @ApiProperty({
    format: 'date-time',
    description: 'End of the period just paid for.',
  })
  periodEnd: string;
}

/**
 * GET /providers/me/credits — the two credit balances.
 *
 * Not behind the subscription feature flag: credits can be granted by an
 * admin or bought outright, so a provider on the free plan can still hold
 * them, and answering 501 here would hide a balance that is really there.
 */
export class CreditBalancesResponse {
  @ApiProperty({ description: 'Remaining SMS credits.' }) sms: number;

  @ApiProperty({ description: 'Remaining visibility credits.' })
  visibility: number;
}

/** A write that has no useful body — cancellation. */
export class OkResponse {
  @ApiProperty({ example: true }) ok: boolean;
}
