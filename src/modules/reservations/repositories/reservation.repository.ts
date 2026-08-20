import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  EntityManager,
  FindOptionsWhere,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { Reservation } from '../entities/reservation.entity';
import {
  DisputeResolution,
  DisputeStatus,
  RemainderStatus,
  ReservationStatus,
} from '../../../common/enums';

type HoldInsertData = Pick<
  Reservation,
  | 'providerId'
  | 'clientId'
  | 'startTime'
  | 'endTime'
  | 'totalPriceRial'
  | 'bookingFeeRial'
  | 'totalDurationMin'
  | 'holdExpiresAt'
  // The pricing snapshot, frozen at hold time so no later settings change
  // can re-price a booking that was already sold.
  | 'depositFloorBp'
  | 'depositRial'
  | 'guaranteeFeeRial'
  | 'remainderRial'
  | 'remainderStatus'
  | 'commissionRateBp'
  | 'commissionApplies'
  | 'cancelFarHours'
  | 'cancelNearHours'
  | 'cancelMidPenaltyBp'
  | 'disputeWindowHours'
  | 'providerCompensationRateBp'
> & {
  /**
   * Optional pre-generated id. Hold creation (ReservationsService.createHold)
   * generates this UUID BEFORE the insert so the ephemeral Redis slot lock
   * and the persisted row agree on "this reservation's id" before either
   * exists. Reschedule's replacement row omits it and lets Postgres assign
   * one instead, since that row is created directly as `confirmed` with no
   * Redis lock involved.
   */
  id?: string;
};

export interface ProviderCancellationCount {
  providerId: string;
  count: number;
}

export interface ReservationMetrics {
  byStatus: Partial<Record<ReservationStatus, number>>;
  totalCreated: number;
  /**
   * Per-provider count of provider-initiated cancellations in [from,to) by
   * created_at — the admin fraud-watch signal (docs/roadmap.md §6/§15: "a
   * rate well above their peers' is a signal worth a manual look"). Sorted
   * highest-count-first.
   */
  providerCancellations: ProviderCancellationCount[];
}

/**
 * The ONLY class allowed to touch TypeORM for the reservations table — the
 * one table with a database-level guarantee beyond what any repository
 * method can express: the `no_overlapping_reservations` EXCLUDE constraint
 * (see the entity's own header). Every write path here that could produce a
 * held/confirmed row must let a Postgres 23P01 propagate UNCAUGHT — that
 * error IS the concurrency backstop working as designed, and a later
 * phase's exception filter translates it into SLOT_UNAVAILABLE by
 * constraint name.
 */
@Injectable()
export class ReservationRepository {
  constructor(
    @InjectRepository(Reservation)
    private readonly repo: Repository<Reservation>,
  ) {}

  private scoped(em?: EntityManager): Repository<Reservation> {
    return em ? em.getRepository(Reservation) : this.repo;
  }

  findById(id: string): Promise<Reservation | null> {
    return this.repo.findOne({ where: { id } });
  }

  /** relations: lineItems, payment, dispute, provider, client — the detail endpoint + ownership guard's data source. */
  findByIdWithDetails(id: string): Promise<Reservation | null> {
    return this.repo.findOne({
      where: { id },
      relations: {
        lineItems: true,
        payments: true,
        dispute: true,
        provider: true,
        client: true,
      },
    });
  }

  /**
   * findOne with a pessimistic write lock. MUST be called with an `em` that
   * is already inside `dataSource.transaction(...)` — Postgres has nothing
   * to hold a row lock in otherwise. Every status-mutating flow (confirm,
   * cancel, reschedule, outcome, hold-expiry) loads its row through this so
   * two concurrent writers can never interleave on the same reservation.
   */
  lockById(id: string, em: EntityManager): Promise<Reservation | null> {
    return this.scoped(em).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /**
   * Inserts a HELD row. Status is hardcoded here — never accepted as input —
   * because this method's entire reason to exist is "the one true way a
   * hold is born". `em` is REQUIRED: this is always composed with
   * ReservationLineItemRepository.insertMany inside one transaction. Zero
   * try/catch around the write — see the class header.
   */
  insertHold(data: HoldInsertData, em: EntityManager): Promise<Reservation> {
    const repo = this.scoped(em);
    const reservation = repo.create({
      ...data,
      status: ReservationStatus.HELD,
    });
    return repo.save(reservation);
  }

  /** Persists state-machine output (status/cancelledBy/cancelledAt/outcomeRecordedAt/etc). */
  save(reservation: Reservation, em?: EntityManager): Promise<Reservation> {
    return this.scoped(em).save(reservation);
  }

  /**
   * Persists SettlementService's decision (settlement.calculator.ts) onto
   * the reservation it was computed for. `em` REQUIRED — always called from
   * inside the same transaction as the status transition and any wallet
   * credit it produced, so a reservation can never end up with a status
   * change but no settlement decision (or vice versa).
   */
  async updateSettlement(
    id: string,
    settlement: {
      settlementProviderPayableRial: number;
      settlementPlatformFeeRial: number;
    },
    em: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update(
      { id },
      // Stamped in the same write: settlementSettledAt is what makes a second
      // settle() call a no-op, so it must never be able to lag the amounts.
      { ...settlement, settlementSettledAt: new Date() },
    );
  }

  /**
   * A client's outcomes inside a rolling window, for credibility scoring.
   *
   * Counted from history rather than from an incrementing tally, because a
   * strike has to age out on its own once it leaves the window — something a
   * counter that only goes up cannot express.
   *
   * "Late cancel" means a cancellation that actually cost the client money;
   * an early, free cancellation is exactly the behaviour the policy wants to
   * encourage and must never count against them.
   */
  async countOutcomesForClient(
    clientId: string,
    since: Date,
    em?: EntityManager,
  ): Promise<{ noShow: number; lateCancel: number; completed: number }> {
    const rows = await this.scoped(em)
      .createQueryBuilder('r')
      .select('r.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect(
        'COALESCE(SUM(CASE WHEN r.settlement_provider_payable_rial > 0 THEN 1 ELSE 0 END), 0)',
        'penalised',
      )
      .where('r.client_id = :clientId', { clientId })
      .andWhere('r.end_time >= :since', { since })
      .groupBy('r.status')
      .getRawMany<{ status: string; count: string; penalised: string }>();

    let noShow = 0;
    let lateCancel = 0;
    let completed = 0;
    for (const row of rows) {
      if (row.status === (ReservationStatus.NO_SHOW_CLIENT as string)) {
        noShow += Number(row.count);
      } else if (row.status === (ReservationStatus.COMPLETED as string)) {
        completed += Number(row.count);
      } else if (
        row.status === (ReservationStatus.CANCELLED_CLIENT as string)
      ) {
        lateCancel += Number(row.penalised);
      }
    }
    return { noShow, lateCancel, completed };
  }

  /** The remainder's lifecycle is owned by SettlementRequestService alone. */
  async setRemainderStatus(
    id: string,
    remainderStatus: RemainderStatus,
    em: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, { remainderStatus });
  }

  /**
   * Lock a reservation and report whether it has already been settled.
   *
   * Read under the caller's row lock rather than from a stale in-memory copy:
   * two outcome paths racing (a provider recording completion while the
   * outcome-default job fires) must not both see "not settled yet".
   */
  async isSettled(id: string, em: EntityManager): Promise<boolean> {
    const row = await this.scoped(em).findOne({
      where: { id },
      select: { id: true, settlementSettledAt: true },
    });
    return row?.settlementSettledAt != null;
  }

  /**
   * tstzrange overlap: start_time < endUtc AND end_time > startUtc, for the
   * given statuses. Defaults to [HELD, CONFIRMED] — deliberately the exact
   * same set the `no_overlapping_reservations` constraint's WHERE clause
   * considers "occupying" a slot, so this method and the DB constraint can
   * never disagree about what counts as a conflict.
   */
  findManyOverlapping(
    providerId: string,
    startUtc: Date,
    endUtc: Date,
    statuses: ReservationStatus[] = [
      ReservationStatus.HELD,
      ReservationStatus.CONFIRMED,
    ],
  ): Promise<Reservation[]> {
    return this.repo
      .createQueryBuilder('r')
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.status IN (:...statuses)', { statuses })
      .andWhere('r.start_time < :endUtc', { endUtc })
      .andWhere('r.end_time > :startUtc', { startUtc })
      .getMany();
  }

  /**
   * The provider-facing calendar list (GET /providers/me/reservations).
   * `from`/`to` are independently optional — an omitted bound means "no
   * limit on that side", so a provider can ask for "everything up to today"
   * or "everything from today onward" without a synthetic epoch/far-future
   * placeholder date at the call site. Loads `client` so the response DTO can
   * apply the contact-exchange rule (client name always shown, phone only
   * once canExposeCounterpartyPhone(status) is true).
   */
  /**
   * Bookings for the iCalendar subscription feed.
   *
   * Separate from listForProviderCalendar because it additionally loads
   * `lineItems` — the feed puts service names in the event title, and without
   * the relation they would silently render as a bare client name. Kept as
   * its own method rather than widening the paged list query, which does not
   * need the extra join on every dashboard page load.
   */
  listForCalendarFeed(
    providerId: string,
    from: Date,
    to: Date,
    limit = 500,
  ): Promise<Reservation[]> {
    return this.repo.find({
      where: { providerId, startTime: Between(from, to) },
      relations: { client: true, lineItems: true },
      order: { startTime: 'ASC' },
      take: limit,
    });
  }

  listForProviderCalendar(
    providerId: string,
    opts: {
      from?: Date;
      to?: Date;
      status?: ReservationStatus;
      page: number;
      limit: number;
    },
  ): Promise<[Reservation[], number]> {
    const where: FindOptionsWhere<Reservation> = { providerId };
    if (opts.from && opts.to) {
      where.startTime = Between(opts.from, opts.to);
    } else if (opts.from) {
      where.startTime = MoreThanOrEqual(opts.from);
    } else if (opts.to) {
      where.startTime = LessThanOrEqual(opts.to);
    }
    if (opts.status) {
      where.status = opts.status;
    }

    return this.repo.findAndCount({
      where,
      relations: { client: true },
      order: { startTime: 'ASC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }

  /** relations: provider, lineItems. Order: startTime DESC (most recent booking first). */
  listForClient(
    clientId: string,
    opts: { status?: ReservationStatus; page: number; limit: number },
  ): Promise<[Reservation[], number]> {
    return this.repo.findAndCount({
      where: { clientId, ...(opts.status ? { status: opts.status } : {}) },
      relations: { provider: true, lineItems: true },
      order: { startTime: 'DESC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }

  /**
   * The payout aggregation input query — and, as of the money-layer rebuild
   * (docs/roadmap-v1-core.md §1.7), the query that decides which
   * reservations are ready for their ACTUAL Vandar escrow release, not just
   * a reporting rollup: PayoutsService calls paymentProvider.release() for
   * every row this returns. `settlement_provider_payable_rial > 0` is now
   * the primary payability signal (SettlementService persists it at
   * cancel/outcome time — see Reservation's own doc comment) rather than a
   * hardcoded status list, so a late-cancellation's 90% provider share
   * (status CANCELLED_CLIENT) is picked up by the exact same query as a
   * completed/no-show reservation's 100% share — one release path, not two.
   * The `status IN (...)` clause stays as defense-in-depth (a reservation in
   * any OTHER status should never have a positive settlement figure; this
   * catches that as a bug rather than silently paying it out).
   *
   * Other rules unchanged from the pre-rebuild version: a reservation
   * already paid out (present in payout_line_items) never appears again; an
   * open dispute excludes a reservation from THIS run (it can pay in a
   * later run once resolved); an `overturned` dispute excludes it forever
   * (and — new in this rebuild — triggers an automatic client wallet refund
   * instead, via AdminService.resolveDispute -> SettlementService).
   */
  /**
   * Has this client ever completed a booking with this provider before?
   *
   * The "first booking only" half of the commission rule
   * (docs/سند-مدل-درآمدی-Vaghty.md §6.1). Deliberately counts only genuinely
   * finished visits — `completed` and `no_show_client`, the two outcomes that
   * pay the provider. A cancelled booking is not a relationship, so a client
   * who booked once and cancelled is still a new client the next time, and
   * the provider owes commission on the visit that actually happens.
   *
   * `before` is the candidate booking's own creation time, so re-running the
   * decision later cannot change the answer.
   */
  async hasPriorCompletedBooking(
    clientId: string,
    providerId: string,
    before: Date,
    em?: EntityManager,
  ): Promise<boolean> {
    return this.scoped(em)
      .createQueryBuilder('r')
      .where('r.client_id = :clientId', { clientId })
      .andWhere('r.provider_id = :providerId', { providerId })
      .andWhere('r.created_at < :before', { before })
      .andWhere('r.status IN (:...statuses)', {
        statuses: [
          ReservationStatus.COMPLETED,
          ReservationStatus.NO_SHOW_CLIENT,
        ],
      })
      .getExists();
  }

  findPayableInPeriod(
    periodStartIso: string,
    periodEndIso: string,
  ): Promise<Reservation[]> {
    return this.repo
      .createQueryBuilder('r')
      .leftJoin('r.dispute', 'd')
      .where('r.settlement_provider_payable_rial > 0')
      .andWhere('r.status IN (:...statuses)', {
        statuses: [
          ReservationStatus.COMPLETED,
          ReservationStatus.NO_SHOW_CLIENT,
          ReservationStatus.CANCELLED_CLIENT,
        ],
      })
      .andWhere('r.end_time >= :periodStart', { periodStart: periodStartIso })
      .andWhere('r.end_time < :periodEnd', { periodEnd: periodEndIso })
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM payout_line_items pli WHERE pli.reservation_id = r.id)',
      )
      .andWhere(
        '(d.id IS NULL OR (d.status = :resolvedStatus AND d.resolution = :upheldResolution))',
        {
          resolvedStatus: DisputeStatus.RESOLVED,
          upheldResolution: DisputeResolution.UPHELD,
        },
      )
      .orderBy('r.provider_id', 'ASC')
      .addOrderBy('r.end_time', 'ASC')
      .getMany();
  }

  /**
   * One grouped query: COUNT(*) GROUP BY status for reservations CREATED in
   * [from, to). byStatus is the per-status breakdown; totalCreated is their
   * sum, computed from the same result set rather than a second query. A
   * second grouped query (same window, status=CANCELLED_PROVIDER,
   * GROUP BY provider_id) feeds providerCancellations — it can't share the
   * first result set without densifying every (status, provider) pair for a
   * breakdown that only needs one status.
   */
  async getMetrics(range: {
    from: Date;
    to: Date;
  }): Promise<ReservationMetrics> {
    const rows = await this.repo
      .createQueryBuilder('r')
      .select('r.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('r.created_at >= :from', { from: range.from })
      .andWhere('r.created_at < :to', { to: range.to })
      .groupBy('r.status')
      .getRawMany<{ status: ReservationStatus; count: string }>();

    const byStatus: Partial<Record<ReservationStatus, number>> = {};
    let totalCreated = 0;
    for (const row of rows) {
      const count = Number(row.count);
      byStatus[row.status] = count;
      totalCreated += count;
    }

    const cancellationRows = await this.repo
      .createQueryBuilder('r')
      .select('r.provider_id', 'providerId')
      .addSelect('COUNT(*)', 'count')
      .where('r.created_at >= :from', { from: range.from })
      .andWhere('r.created_at < :to', { to: range.to })
      .andWhere('r.status = :status', {
        status: ReservationStatus.CANCELLED_PROVIDER,
      })
      .groupBy('r.provider_id')
      .orderBy('count', 'DESC')
      .getRawMany<{ providerId: string; count: string }>();

    return {
      byStatus,
      totalCreated,
      providerCancellations: cancellationRows.map((row) => ({
        providerId: row.providerId,
        count: Number(row.count),
      })),
    };
  }

  /**
   * The admin oversight list (GET /admin/reservations). Same optional
   * from/to/status construction as listForProviderCalendar, plus an
   * optional providerId filter — admin sees every provider, not just one.
   * Loads `provider`/`client` unconditionally: admin sees both parties'
   * phones regardless of reservation status (the contact-exchange rule
   * protects strangers from each other, not the platform from its own
   * admin).
   */
  listForAdminPaged(opts: {
    from?: Date;
    to?: Date;
    status?: ReservationStatus;
    providerId?: string;
    page: number;
    limit: number;
  }): Promise<[Reservation[], number]> {
    const where: FindOptionsWhere<Reservation> = {};
    if (opts.from && opts.to) {
      where.startTime = Between(opts.from, opts.to);
    } else if (opts.from) {
      where.startTime = MoreThanOrEqual(opts.from);
    } else if (opts.to) {
      where.startTime = LessThanOrEqual(opts.to);
    }
    if (opts.status) {
      where.status = opts.status;
    }
    if (opts.providerId) {
      where.providerId = opts.providerId;
    }

    return this.repo.findAndCount({
      where,
      relations: { provider: true, client: true },
      order: { startTime: 'DESC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }
}
