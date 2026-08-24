import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Payout } from '../entities/payout.entity';
import { PayoutLineItem } from '../entities/payout-line-item.entity';
import { PayoutProviderContext } from '../dto/admin-payout.response';
import { LedgerAccountKind, PayoutStatus } from '../../../common/enums';
import { returnedRows } from '../../../common/utils/raw-result.util';

type PayoutInsertData = Pick<
  Payout,
  'providerId' | 'periodStart' | 'periodEnd'
>;
type PayoutLineInsertData = Pick<
  PayoutLineItem,
  'reservationId' | 'amountRial'
>;

/**
 * The ONLY class allowed to touch TypeORM for the payouts table. V1 moves
 * money outside this system (manual bank transfer) — this repository only
 * records that it happened, never triggers a transfer itself.
 */
@Injectable()
export class PayoutRepository {
  constructor(
    @InjectRepository(Payout) private readonly repo: Repository<Payout>,
  ) {}

  private scoped(em?: EntityManager): Repository<Payout> {
    return em ? em.getRepository(Payout) : this.repo;
  }

  findByIdWithLineItems(id: string): Promise<Payout | null> {
    return this.repo.findOne({ where: { id }, relations: { lineItems: true } });
  }

  /** Idempotency check before running the aggregation for a (provider, period) pair a second time. */
  findByProviderAndPeriod(
    providerId: string,
    periodStart: string,
    periodEnd: string,
  ): Promise<Payout | null> {
    return this.repo.findOne({ where: { providerId, periodStart, periodEnd } });
  }

  listByProviderPaged(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<[Payout[], number]> {
    return this.repo.findAndCount({
      where: { providerId },
      relations: { lineItems: true },
      order: { periodStart: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /**
   * Admin preview of a period's payouts, optionally filtered by status.
   * Eager-loads each line item's reservation (not just its id) so the admin
   * can see WHICH visit and WHEN, not just an amount — the one place this
   * repository loads two levels deep, since it's also the only caller that
   * needs it.
   */
  listByPeriod(
    periodStart: string,
    periodEnd: string,
    status?: PayoutStatus,
  ): Promise<Payout[]> {
    return this.repo.find({
      where: { periodStart, periodEnd, ...(status ? { status } : {}) },
      relations: { lineItems: { reservation: true } },
    });
  }

  /**
   * Everything the admin payouts console needs about the providers in a
   * batch, in ONE query rather than three per row.
   *
   * The three facts it joins — who the provider is, whether they have a
   * verified account, and whether their wallet is negative — live in three
   * tables, and the console renders a whole period at once. Fetching them per
   * row is the N+1 that turns a fifty-provider batch into a hundred and fifty
   * round trips on the screen an operator is trying to work quickly.
   *
   * `blockedReason` is decided here, in the same precedence
   * `EarningsService` uses for the provider's own view: no account, then
   * unverified account, then negative balance. A provider with neither an
   * account nor a positive balance is told about the account first, because
   * that is the thing they can act on.
   *
   * A provider with no wallet account row at all reads as a zero balance, not
   * as blocked: the account is created lazily on the first posting, so its
   * absence means «nothing has settled yet», which is not a debt.
   */
  async findProviderContexts(
    providerIds: readonly string[],
  ): Promise<Map<string, PayoutProviderContext>> {
    if (providerIds.length === 0) return new Map();

    const rows = returnedRows<{
      provider_id: string;
      display_name: string;
      phone: string;
      balance_rial: string | null;
      has_account: boolean;
      verified: boolean;
    }>(
      await this.repo.manager.query(
        `SELECT p.id                                   AS provider_id,
                p.display_name                         AS display_name,
                p.phone                                AS phone,
                la.balance_rial                        AS balance_rial,
                (ppa.id IS NOT NULL)                   AS has_account,
                (ppa.verified_at IS NOT NULL)          AS verified
           FROM providers p
           LEFT JOIN provider_payout_accounts ppa ON ppa.provider_id = p.id
           LEFT JOIN ledger_accounts la
                  ON la.owner_id = p.id AND la.kind = $2
          WHERE p.id = ANY($1::uuid[])`,
        [[...providerIds], LedgerAccountKind.PROVIDER_WALLET],
      ),
    );

    return new Map(
      rows.map((row) => {
        const walletBalanceRial = Number(row.balance_rial ?? 0);
        return [
          row.provider_id,
          {
            displayName: row.display_name,
            phone: row.phone,
            walletBalanceRial,
            blockedReason: !row.has_account
              ? ('no_account' as const)
              : !row.verified
                ? ('account_unverified' as const)
                : walletBalanceRial < 0
                  ? ('negative_balance' as const)
                  : null,
          },
        ];
      }),
    );
  }

  /**
   * `em` REQUIRED — one transaction inserts the Payout row AND its
   * PayoutLineItem rows. totalAmountRial is computed HERE from the items,
   * never trusted from the caller, so it can never drift from what the line
   * items actually add up to.
   */
  async insertWithLineItems(
    data: PayoutInsertData,
    items: PayoutLineInsertData[],
    em: EntityManager,
  ): Promise<Payout> {
    const payoutRepo = em.getRepository(Payout);
    const lineItemRepo = em.getRepository(PayoutLineItem);

    const totalAmountRial = items.reduce(
      (sum, item) => sum + item.amountRial,
      0,
    );
    const payout = await payoutRepo.save(
      payoutRepo.create({
        ...data,
        totalAmountRial,
        status: PayoutStatus.PENDING,
      }),
    );
    const lineItems = await lineItemRepo.save(
      lineItemRepo.create(
        items.map((item) => ({ ...item, payoutId: payout.id })),
      ),
    );
    payout.lineItems = lineItems;
    return payout;
  }

  /** Sets status=PAID, paidAt=now. No-op (returns the unchanged row) if already paid — a retried admin action must never overwrite the original paidAt. */
  /**
   * A payout that drains a provider's wallet rather than aggregating
   * reservations.
   *
   * No line items, deliberately. The balance being paid is the net of
   * everything that ever settled for that provider — completed bookings,
   * cancellation penalties, compensation charges, a reversed earlier
   * payout — so itemising it against reservations would invent a breakdown
   * that does not correspond to this transfer. The real itemisation lives in
   * the ledger, where it is complete and cannot drift.
   */
  insertForWalletDrain(
    data: { providerId: string; totalAmountRial: number },
    em: EntityManager,
  ): Promise<Payout> {
    const repo = em.getRepository(Payout);
    // Informational only now: a wallet drain covers "everything owed as of
    // now", not a calendar window.
    const today = new Date().toISOString().slice(0, 10);
    return repo.save(
      repo.create({
        ...data,
        periodStart: today,
        periodEnd: today,
        status: PayoutStatus.PENDING,
      }),
    );
  }

  async markPaid(id: string, em?: EntityManager): Promise<Payout> {
    const repo = this.scoped(em);
    const payout = await repo.findOneOrFail({ where: { id } });
    if (payout.status === PayoutStatus.PAID) {
      return payout;
    }
    await repo.update(
      { id },
      { status: PayoutStatus.PAID, paidAt: new Date() },
    );
    return repo.findOneOrFail({ where: { id } });
  }
}
