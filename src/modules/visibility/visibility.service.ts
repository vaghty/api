import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { VisibilityPlacementRepository } from './repositories/visibility-placement.repository';
import { VisibilityPlacement } from './entities/visibility-placement.entity';
import { applyDensityCap, RankedItem } from './density-cap';
import { LedgerService } from '../ledger/ledger.service';
import {
  EntitlementsService,
  ENTITLEMENTS,
} from '../subscriptions/entitlements.service';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  VisibilityPlacementStatus,
  VisibilityPlacementType,
  VisibilityPricingModel,
} from '../../common/enums';

/**
 * Paid placement (revenue doc §5.1).
 *
 * The density cap is applied here, not by callers. A ranking path that
 * forgot to interleave through this service would quietly show a page full
 * of ads — and because that page would also earn more, nothing about the
 * metrics would flag it. Rules whose violation is profitable have to be
 * structural.
 */
@Injectable()
export class VisibilityService {
  private readonly logger = new Logger(VisibilityService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly placements: VisibilityPlacementRepository,
    private readonly ledger: LedgerService,
    private readonly entitlements: EntitlementsService,
    private readonly config: ConfigService,
  ) {}

  private get enabled(): boolean {
    return this.config.get<boolean>('features.visibility') === true;
  }

  /**
   * Interleave sponsored providers into an organic ranking.
   *
   * With the flag off this returns the organic list untouched, which is what
   * makes the feature safe to ship dark: the ranking calls it unconditionally
   * and gets today's behaviour until someone flips the switch.
   */
  async rank<T extends RankedItem>(input: {
    organic: readonly T[];
    type: VisibilityPlacementType;
    scope: string | null;
    toItem: (placement: VisibilityPlacement) => T;
    now?: Date;
  }): Promise<T[]> {
    if (!this.enabled || input.organic.length === 0) {
      return [...input.organic];
    }

    const eligible = await this.placements.findEligible(
      input.type,
      input.scope,
      input.now ?? new Date(),
      // Never need more sponsored candidates than the cap could possibly
      // seat on this page.
      Math.ceil(input.organic.length / 4) + 1,
    );
    if (eligible.length === 0) {
      return [...input.organic];
    }

    const ranked = applyDensityCap(input.organic, eligible.map(input.toItem));
    // Charged for what was actually SEATED, never for what was merely
    // eligible: the density cap and the de-duplication both drop candidates,
    // and billing a salon for a slot their ad never occupied is the fastest
    // way to lose a small business's custom.
    //
    // Matched on `placementId` when the caller supplies one, falling back to
    // `id` for callers whose items are keyed by placement. The fallback is
    // what keeps this correct for both conventions — see RankedItem's own
    // comment on why the two identities cannot be one field.
    await this.placements.recordImpressions(
      eligible
        .filter((placement) =>
          ranked.some(
            (item) => (item.placementId ?? item.id) === placement.id,
          ),
        )
        .map((placement) => placement.id),
    );
    return ranked;
  }

  async listForProvider(providerId: string): Promise<VisibilityPlacement[]> {
    return this.placements.listForProvider(providerId);
  }

  /** Buy a placement. Time-based campaigns are charged up front. */
  async create(input: {
    providerId: string;
    type: VisibilityPlacementType;
    pricingModel: VisibilityPricingModel;
    scope: string | null;
    startsAt: Date;
    endsAt: Date;
    budgetRial: number;
    cpaRial: number;
    flatPriceRial: number;
  }): Promise<VisibilityPlacement> {
    if (!this.enabled) {
      throw new DomainException('FEATURE_DISABLED');
    }
    const allowed = await this.entitlements.has(
      input.providerId,
      ENTITLEMENTS.VISIBILITY_PLACEMENTS,
    );
    if (!allowed) {
      throw new DomainException('ENTITLEMENT_REQUIRED');
    }
    if (input.endsAt <= input.startsAt) {
      throw new DomainException('VALIDATION_ERROR');
    }

    return this.dataSource.transaction(async (em) => {
      const placement = await this.placements.insert(
        { ...input, status: VisibilityPlacementStatus.ACTIVE },
        em,
      );
      if (
        input.pricingModel === VisibilityPricingModel.TIME &&
        input.flatPriceRial > 0
      ) {
        await this.charge(
          input.providerId,
          input.flatPriceRial,
          `visibility:${placement.id}`,
          em,
        );
        await this.placements.update(
          placement.id,
          { spentRial: input.flatPriceRial },
          em,
        );
      }
      return placement;
    });
  }

  /**
   * Charge a CPA placement for a booking it produced.
   *
   * Returns false rather than throwing when the budget will not cover it:
   * the booking is real and must not fail because a campaign ran out. The
   * salon simply stops being charged, which is the correct end state.
   */
  async chargeConversion(
    placementId: string,
    reservationId: string,
  ): Promise<boolean> {
    if (!this.enabled) {
      return false;
    }
    const placement = await this.placements.findById(placementId);
    if (
      !placement ||
      placement.pricingModel !== VisibilityPricingModel.CPA ||
      placement.cpaRial <= 0
    ) {
      return false;
    }

    return this.dataSource.transaction(async (em) => {
      const charged = await this.placements.tryCharge(
        placement.id,
        placement.cpaRial,
        em,
      );
      if (!charged) {
        this.logger.log(
          `Placement ${placement.id} is out of budget; booking ${reservationId} ` +
            `is attributed but not charged.`,
        );
        return false;
      }
      await this.charge(
        placement.providerId,
        placement.cpaRial,
        `visibility-cpa:${reservationId}:${placement.id}`,
        em,
      );
      return true;
    });
  }

  /** Sweep fully-spent campaigns out of the eligible pool. */
  async retireExhausted(): Promise<number> {
    if (!this.enabled) {
      return 0;
    }
    return this.placements.markExhausted();
  }

  private async charge(
    providerId: string,
    amountRial: number,
    idempotencyKey: string,
    em: Parameters<LedgerService['post']>[1],
  ): Promise<void> {
    await this.ledger.post(
      {
        kind: LedgerTransactionKind.VISIBILITY_CHARGE,
        idempotencyKey,
        description: `visibility charge for provider ${providerId}`,
        legs: [
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: providerId,
            amountRial,
          },
          {
            kind: LedgerAccountKind.REVENUE_VISIBILITY,
            ownerType: LedgerOwnerType.PLATFORM,
            ownerId: null,
            amountRial: -amountRial,
          },
        ],
      },
      em,
    );
  }
}
