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
  | 'walletAppliedRial'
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

/**
 * The provider-facing analytics shapes (B1/B2/B3). They live here rather
 * than in a DTO file because they are what the SQL below actually returns —
 * the response DTOs are a presentation layer over them, and keeping the two
 * separate is what lets the endpoint round a rate or rename a field without
 * anyone editing a query.
 */
export interface ProviderStatusCounts {
  /** Every terminal + confirmed status seen in the window, with its count. */
  byStatus: Partial<Record<ReservationStatus, number>>;
  /** SUM(total_price_rial) over completed bookings only. */
  completedRevenueRial: number;
  /**
   * SUM(settlement_provider_payable_rial) over rows where a settlement
   * decision exists. Distinct from `completedRevenueRial` on purpose: gross
   * is what the client was charged, net is what the provider actually keeps
   * after commission and cancellation splits, and a stats screen that shows
   * only one of them is answering the wrong question half the time.
   */
  settledPayableRial: number;
}

export interface NewVsReturningCounts {
  newBookings: number;
  returningBookings: number;
}

export interface TimeseriesBucketRow {
  /** Tehran calendar date at the START of the bucket, `YYYY-MM-DD`. */
  bucket: string;
  bookings: number;
  completed: number;
  revenueRial: number;
}

export interface TopServiceRow {
  serviceId: string;
  serviceName: string;
  bookings: number;
  revenueRial: number;
}

export interface HourHistogramRow {
  /** Tehran wall-clock hour, 0..23. */
  hour: number;
  bookings: number;
}

export interface RepeatClientCounts {
  distinctClients: number;
  repeatClients: number;
}

export const PROVIDER_CLIENT_SORTS = [
  'recent',
  'visits',
  'value',
  'name',
] as const;
export type ProviderClientSort = (typeof PROVIDER_CLIENT_SORTS)[number];

/** One row of the provider's CRM list (B4), and the core of B5's detail. */
export interface ProviderClientRow {
  clientId: string;
  name: string | null;
  phone: string;
  /** Bookings that were not holds — the provider's own "how many times". */
  visits: number;
  completed: number;
  noShows: number;
  cancellations: number;
  firstVisitAt: Date | null;
  lastVisitAt: Date | null;
  /** Gross price of this client's COMPLETED bookings with this provider. */
  lifetimeValueRial: number;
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

  /**
   * When the OLDEST strike still inside the window happened.
   *
   * The counts above answer "how many"; this answers "until when". A rolling
   * window means a strike disappears on its own, and the date it does is the
   * single most useful thing a penalised client can be told — it turns an
   * unexplained higher price into a rule with an end. Returns null when there
   * is nothing to age out.
   *
   * Deliberately the same predicate as countOutcomesForClient — `end_time`,
   * the same `since` bound, and the same definition of a penalised
   * cancellation. If the two ever disagreed, the app would show a date on
   * which nothing changes, which is worse than showing no date.
   */
  async findOldestStrikeAt(
    clientId: string,
    since: Date,
    em?: EntityManager,
  ): Promise<Date | null> {
    const row = await this.scoped(em)
      .createQueryBuilder('r')
      .select('MIN(r.end_time)', 'oldest')
      .where('r.client_id = :clientId', { clientId })
      .andWhere('r.end_time >= :since', { since })
      .andWhere(
        `(r.status = :noShow
          OR (r.status = :cancelled AND r.settlement_provider_payable_rial > 0))`,
        {
          noShow: ReservationStatus.NO_SHOW_CLIENT,
          cancelled: ReservationStatus.CANCELLED_CLIENT,
        },
      )
      .getRawOne<{ oldest: Date | null }>();
    return row?.oldest ?? null;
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

  /**
   * The provider's agenda over a bounded date range — UNPAGINATED (B6).
   *
   * Separate from listForProviderCalendar rather than a `limit: undefined`
   * branch on it, because the two have different safety stories and should
   * not be able to be confused for one another: that one is bounded by a page
   * size, this one is bounded by the caller having already checked the range
   * length (ProvidersService.getAgenda). A method that is safe only when its
   * caller did something first should at least be named differently from the
   * one that is safe on its own.
   *
   * `[from, to)` is half-open — the caller builds it with
   * tehranDateRangeToUtcInterval, whose `end` is the start of the day after
   * the last requested day. Runs on IDX_61da871d4a11a94dbcb1b5c9dd
   * (provider_id, start_time), which already exists.
   */
  listForProviderRange(
    providerId: string,
    from: Date,
    to: Date,
  ): Promise<Reservation[]> {
    return this.repo
      .createQueryBuilder('reservation')
      .leftJoinAndSelect('reservation.client', 'client')
      .where('reservation.provider_id = :providerId', { providerId })
      .andWhere('reservation.start_time >= :from', { from })
      .andWhere('reservation.start_time < :to', { to })
      .orderBy('reservation.start_time', 'ASC')
      .getMany();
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

  // ── Provider analytics (B1/B2/B3) ────────────────────────────────────
  //
  // Everything below aggregates IN POSTGRES and returns scalars or short
  // grouped rows. None of it loads reservations into Node. That is not a
  // micro-optimisation: the natural way to write "revenue this month" is to
  // page through reservations and add them up, which is correct on the seed
  // data and silently truncates at the page limit for exactly the busy
  // providers who care most about the number.
  //
  // Every one of them windows on `start_time`, not `created_at`. A provider
  // asking "how did August go" means appointments that HAPPENED in August,
  // not bookings that were made in August — the admin metrics query above
  // windows on created_at because it is measuring platform activity, which
  // is the opposite question. The two are easy to confuse and produce
  // plausible-looking wrong answers when confused, so the distinction is
  // stated at every call site.
  //
  // `held` is excluded everywhere. A hold is an un-checked-out cart with a
  // TTL, not a booking; counting them would inflate every provider's numbers
  // by their abandonment rate.

  /**
   * B1's core: per-status counts plus the two money sums, in one pass.
   */
  async getProviderStatusCounts(
    providerId: string,
    range: { start: Date; end: Date },
  ): Promise<ProviderStatusCounts> {
    const rows = await this.repo
      .createQueryBuilder('r')
      .select('r.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect(
        `COALESCE(SUM(r.total_price_rial) FILTER (WHERE r.status = :completed), 0)`,
        'completedRevenue',
      )
      .addSelect(
        `COALESCE(SUM(r.settlement_provider_payable_rial), 0)`,
        'settledPayable',
      )
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.start_time >= :start', { start: range.start })
      .andWhere('r.start_time < :end', { end: range.end })
      .andWhere('r.status != :held', { held: ReservationStatus.HELD })
      .setParameter('completed', ReservationStatus.COMPLETED)
      .groupBy('r.status')
      .getRawMany<{
        status: ReservationStatus;
        count: string;
        completedRevenue: string;
        settledPayable: string;
      }>();

    const byStatus: Partial<Record<ReservationStatus, number>> = {};
    let completedRevenueRial = 0;
    let settledPayableRial = 0;
    for (const row of rows) {
      byStatus[row.status] = Number(row.count);
      // The two FILTER/SUM aggregates are evaluated per GROUP, so each row
      // carries its own group's contribution and the totals are the sums of
      // the column — not the first row's value, which is the mistake this
      // shape invites.
      completedRevenueRial += Number(row.completedRevenue);
      settledPayableRial += Number(row.settledPayable);
    }

    return { byStatus, completedRevenueRial, settledPayableRial };
  }

  /**
   * B1's new-vs-returning split.
   *
   * "New" means this booking is the client's FIRST with this provider, ever —
   * not their first in the window. A client who came in July and again in
   * August is a returning client in August, and a window-local definition
   * would report them as new every time the provider changed the date filter,
   * which makes the metric useless precisely when it is being compared.
   *
   * NOT EXISTS over the covering `(provider_id, client_id)` index added on
   * Day 3 (D3-T04) — the index exists for exactly this predicate and B4's.
   */
  async getNewVsReturning(
    providerId: string,
    range: { start: Date; end: Date },
  ): Promise<NewVsReturningCounts> {
    const row = await this.repo
      .createQueryBuilder('r')
      .select(
        `COUNT(*) FILTER (WHERE NOT EXISTS (
           SELECT 1 FROM reservations prior
           WHERE prior.provider_id = r.provider_id
             AND prior.client_id = r.client_id
             AND prior.status != :held
             AND prior.start_time < r.start_time
         ))`,
        'newBookings',
      )
      .addSelect('COUNT(*)', 'total')
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.start_time >= :start', { start: range.start })
      .andWhere('r.start_time < :end', { end: range.end })
      .andWhere('r.status != :held')
      .setParameter('held', ReservationStatus.HELD)
      .getRawOne<{ newBookings: string; total: string }>();

    const newBookings = Number(row?.newBookings ?? 0);
    const total = Number(row?.total ?? 0);
    return { newBookings, returningBookings: total - newBookings };
  }

  /**
   * B2. `date_trunc` over the Tehran wall clock, so a "day" is the provider's
   * day and not a UTC day offset 3.5 hours from it — at UTC+03:30 a UTC-day
   * bucket would file every appointment before 03:30 local under the previous
   * date, which a provider reads as their morning bookings vanishing.
   *
   * Returns only non-empty buckets. Zero-filling is the SERVICE's job: doing
   * it here would mean generate_series and a join for something four lines of
   * TypeScript do against a Map, and the service already knows the requested
   * range exactly.
   */
  async getTimeseries(
    providerId: string,
    range: { start: Date; end: Date },
    bucket: 'day' | 'week',
  ): Promise<TimeseriesBucketRow[]> {
    // `bucket` is interpolated, not bound, because date_trunc's first
    // argument is a literal Postgres will not accept as a parameter in this
    // position. The union type is the whole defence and it is enforced by
    // the DTO before this is ever called — but a caller reaching here from
    // elsewhere with a string must not be able to inject, so it is checked.
    if (bucket !== 'day' && bucket !== 'week') {
      throw new RangeError(`unsupported bucket: ${String(bucket)}`);
    }

    const rows = await this.repo
      .createQueryBuilder('r')
      .select(
        `to_char(date_trunc('${bucket}', r.start_time AT TIME ZONE 'Asia/Tehran'), 'YYYY-MM-DD')`,
        'bucket',
      )
      .addSelect('COUNT(*)', 'bookings')
      .addSelect(
        'COUNT(*) FILTER (WHERE r.status = :completed)',
        'completed',
      )
      .addSelect(
        `COALESCE(SUM(r.total_price_rial) FILTER (WHERE r.status = :completed), 0)`,
        'revenue',
      )
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.start_time >= :start', { start: range.start })
      .andWhere('r.start_time < :end', { end: range.end })
      .andWhere('r.status != :held', { held: ReservationStatus.HELD })
      .setParameter('completed', ReservationStatus.COMPLETED)
      .groupBy('1')
      .orderBy('1', 'ASC')
      .getRawMany<{
        bucket: string;
        bookings: string;
        completed: string;
        revenue: string;
      }>();

    return rows.map((row) => ({
      bucket: row.bucket,
      bookings: Number(row.bookings),
      completed: Number(row.completed),
      revenueRial: Number(row.revenue),
    }));
  }

  /**
   * B3's top services. Reads the line items' PRICE SNAPSHOT, never the
   * service's current price: a provider who raised their prices last week
   * must not see last month's revenue silently restated upward.
   *
   * Grouped by `service_id` but labelled from the snapshot name, so a renamed
   * service keeps its history under one row rather than splitting in two.
   */
  async getTopServices(
    providerId: string,
    range: { start: Date; end: Date },
    limit: number,
  ): Promise<TopServiceRow[]> {
    const rows = await this.repo
      .createQueryBuilder('r')
      .innerJoin('reservation_line_items', 'li', 'li.reservation_id = r.id')
      .select('li.service_id', 'serviceId')
      .addSelect('MAX(li.service_name_snapshot)', 'serviceName')
      .addSelect('COUNT(*)', 'bookings')
      .addSelect('COALESCE(SUM(li.price_rial_snapshot), 0)', 'revenue')
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.start_time >= :start', { start: range.start })
      .andWhere('r.start_time < :end', { end: range.end })
      .andWhere('r.status = :completed', {
        completed: ReservationStatus.COMPLETED,
      })
      .groupBy('li.service_id')
      .orderBy('revenue', 'DESC')
      .addOrderBy('bookings', 'DESC')
      .limit(limit)
      .getRawMany<{
        serviceId: string;
        serviceName: string;
        bookings: string;
        revenue: string;
      }>();

    return rows.map((row) => ({
      serviceId: row.serviceId,
      serviceName: row.serviceName,
      bookings: Number(row.bookings),
      revenueRial: Number(row.revenue),
    }));
  }

  /** B3's busiest hours, in Tehran wall-clock hours. Sparse; the service densifies. */
  async getHourHistogram(
    providerId: string,
    range: { start: Date; end: Date },
  ): Promise<HourHistogramRow[]> {
    const rows = await this.repo
      .createQueryBuilder('r')
      .select(
        `EXTRACT(HOUR FROM r.start_time AT TIME ZONE 'Asia/Tehran')`,
        'hour',
      )
      .addSelect('COUNT(*)', 'bookings')
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.start_time >= :start', { start: range.start })
      .andWhere('r.start_time < :end', { end: range.end })
      .andWhere('r.status != :held', { held: ReservationStatus.HELD })
      .groupBy('1')
      .orderBy('1', 'ASC')
      .getRawMany<{ hour: string; bookings: string }>();

    return rows.map((row) => ({
      hour: Number(row.hour),
      bookings: Number(row.bookings),
    }));
  }

  /**
   * B3's repeat-client percentage. Counts DISTINCT CLIENTS, not bookings:
   * "what share of my clients come back" is a question about people, and
   * dividing bookings by bookings would let one very loyal client carry the
   * whole number.
   *
   * `repeatClients` counts clients with more than one booking in the window.
   */
  async getRepeatClientCounts(
    providerId: string,
    range: { start: Date; end: Date },
  ): Promise<RepeatClientCounts> {
    // A blank builder off the EntityManager, not `repo.createQueryBuilder`:
    // the outer query selects from the grouped subquery and nothing else, and
    // a repository-scoped builder would have already pinned `reservations` as
    // its FROM, leaving a cross join nobody asked for.
    const row = await this.repo.manager
      .createQueryBuilder()
      .select('COUNT(*)', 'distinctClients')
      .addSelect('COUNT(*) FILTER (WHERE visits > 1)', 'repeatClients')
      .from((sub) => {
        return sub
          .select('r2.client_id', 'client_id')
          .addSelect('COUNT(*)', 'visits')
          .from(Reservation, 'r2')
          .where('r2.provider_id = :providerId')
          .andWhere('r2.start_time >= :start')
          .andWhere('r2.start_time < :end')
          .andWhere('r2.status != :held')
          .groupBy('r2.client_id');
      }, 'per_client')
      .setParameters({
        providerId,
        start: range.start,
        end: range.end,
        held: ReservationStatus.HELD,
      })
      .getRawOne<{ distinctClients: string; repeatClients: string }>();

    return {
      distinctClients: Number(row?.distinctClients ?? 0),
      repeatClients: Number(row?.repeatClients ?? 0),
    };
  }

  // ── Provider CRM (B4/B5) ─────────────────────────────────────────────
  //
  // A provider's client list is not a list of clients — it is an aggregate
  // over reservations, grouped by client. There is no "provider's clients"
  // table and there should not be one: it would be a denormalisation that
  // has to be kept in step with every booking, cancellation and no-show, and
  // the covering `(provider_id, client_id)` index added on Day 3 (D3-T04)
  // exists precisely so the aggregate is cheap enough not to need one.

  /**
   * The provider's client roster, aggregated and paginated (B4).
   *
   * The count is `COUNT(DISTINCT client_id)` and not the number of grouped
   * rows returned, so `total` describes the whole roster rather than the
   * page — the pagination envelope is a lie otherwise, and the frontend's
   * page count with it.
   *
   * `q` searches name and phone together with one ILIKE each. Phone is
   * matched as a suffix-tolerant contains because a provider looking someone
   * up types the last four digits, not `+98912…`.
   */
  async listProviderClientsPaged(
    providerId: string,
    opts: {
      page: number;
      limit: number;
      q?: string;
      sort: ProviderClientSort;
    },
  ): Promise<[ProviderClientRow[], number]> {
    const base = this.repo
      .createQueryBuilder('r')
      .innerJoin('clients', 'c', 'c.id = r.client_id')
      .where('r.provider_id = :providerId', { providerId })
      // Holds are excluded here for the same reason they are excluded from
      // stats: an abandoned checkout is not a client relationship, and a
      // roster full of people who never actually came is worse than useless
      // to someone about to send them a message.
      .andWhere('r.status != :held', { held: ReservationStatus.HELD });

    if (opts.q) {
      const pattern = `%${opts.q.trim()}%`;
      base.andWhere('(c.name ILIKE :pattern OR c.phone ILIKE :pattern)', {
        pattern,
      });
    }

    const totalRow = await base
      .clone()
      .select('COUNT(DISTINCT r.client_id)', 'total')
      .getRawOne<{ total: string }>();

    const orderBy: Record<ProviderClientSort, [string, 'ASC' | 'DESC']> = {
      recent: ['"lastVisitAt"', 'DESC'],
      visits: ['visits', 'DESC'],
      value: ['"lifetimeValueRial"', 'DESC'],
      // NULLS LAST is appended below for `name` only: an unnamed client is a
      // real and common row (the identity of a client is a phone number), and
      // Postgres sorts NULLs first ascending, which would put every anonymous
      // client at the top of an alphabetical list.
      //
      // The SELECTED ALIAS, not `c.name`. The query groups by `r.client_id`,
      // so the raw column is neither grouped nor aggregated and Postgres
      // rejects the whole statement — this sort returned 500 for its entire
      // life, which no type and no build could have caught, because the
      // string is only ever a string until the database reads it. The alias
      // resolves to `MAX(c.name)`, which is that client's name: the group is
      // one client, so max over it is the only value in it.
      name: ['"name"', 'ASC'],
    };
    const [column, direction] = orderBy[opts.sort];

    const rows = await base
      .clone()
      .select('r.client_id', 'clientId')
      .addSelect('MAX(c.name)', 'name')
      .addSelect('MAX(c.phone)', 'phone')
      .addSelect('COUNT(*)', 'visits')
      .addSelect(
        'COUNT(*) FILTER (WHERE r.status = :completed)',
        'completed',
      )
      .addSelect('COUNT(*) FILTER (WHERE r.status = :noShow)', 'noShows')
      .addSelect(
        'COUNT(*) FILTER (WHERE r.status IN (:...cancelled))',
        'cancellations',
      )
      .addSelect('MIN(r.start_time)', 'firstVisitAt')
      .addSelect('MAX(r.start_time)', 'lastVisitAt')
      .addSelect(
        `COALESCE(SUM(r.total_price_rial) FILTER (WHERE r.status = :completed), 0)`,
        'lifetimeValueRial',
      )
      .setParameters({
        completed: ReservationStatus.COMPLETED,
        noShow: ReservationStatus.NO_SHOW_CLIENT,
        cancelled: [
          ReservationStatus.CANCELLED_CLIENT,
          ReservationStatus.CANCELLED_PROVIDER,
        ],
      })
      .groupBy('r.client_id')
      .orderBy(column, direction, opts.sort === 'name' ? 'NULLS LAST' : undefined)
      // A stable tiebreak. Without it, two clients with the same visit count
      // can swap places between page 1 and page 2 and the provider sees one
      // twice and the other never.
      .addOrderBy('r.client_id', 'ASC')
      .offset((opts.page - 1) * opts.limit)
      .limit(opts.limit)
      .getRawMany<{
        clientId: string;
        name: string | null;
        phone: string;
        visits: string;
        completed: string;
        noShows: string;
        cancellations: string;
        firstVisitAt: Date | null;
        lastVisitAt: Date | null;
        lifetimeValueRial: string;
      }>();

    return [
      rows.map((row) => ({
        clientId: row.clientId,
        name: row.name,
        phone: row.phone,
        visits: Number(row.visits),
        completed: Number(row.completed),
        noShows: Number(row.noShows),
        cancellations: Number(row.cancellations),
        firstVisitAt: row.firstVisitAt,
        lastVisitAt: row.lastVisitAt,
        lifetimeValueRial: Number(row.lifetimeValueRial),
      })),
      Number(totalRow?.total ?? 0),
    ];
  }

  /**
   * One client's aggregate with one provider (B5). Null when they have never
   * booked with them — which is what makes the detail endpoint 404 rather
   * than return a page of zeroes for any client id an attacker guesses.
   */
  async getProviderClientAggregate(
    providerId: string,
    clientId: string,
  ): Promise<ProviderClientRow | null> {
    const row = await this.repo
      .createQueryBuilder('r')
      .innerJoin('clients', 'c', 'c.id = r.client_id')
      .select('r.client_id', 'clientId')
      .addSelect('MAX(c.name)', 'name')
      .addSelect('MAX(c.phone)', 'phone')
      .addSelect('COUNT(*)', 'visits')
      .addSelect('COUNT(*) FILTER (WHERE r.status = :completed)', 'completed')
      .addSelect('COUNT(*) FILTER (WHERE r.status = :noShow)', 'noShows')
      .addSelect(
        'COUNT(*) FILTER (WHERE r.status IN (:...cancelled))',
        'cancellations',
      )
      .addSelect('MIN(r.start_time)', 'firstVisitAt')
      .addSelect('MAX(r.start_time)', 'lastVisitAt')
      .addSelect(
        `COALESCE(SUM(r.total_price_rial) FILTER (WHERE r.status = :completed), 0)`,
        'lifetimeValueRial',
      )
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.client_id = :clientId', { clientId })
      .andWhere('r.status != :held', { held: ReservationStatus.HELD })
      .setParameters({
        completed: ReservationStatus.COMPLETED,
        noShow: ReservationStatus.NO_SHOW_CLIENT,
        cancelled: [
          ReservationStatus.CANCELLED_CLIENT,
          ReservationStatus.CANCELLED_PROVIDER,
        ],
      })
      .groupBy('r.client_id')
      .getRawOne<{
        clientId: string;
        name: string | null;
        phone: string;
        visits: string;
        completed: string;
        noShows: string;
        cancellations: string;
        firstVisitAt: Date | null;
        lastVisitAt: Date | null;
        lifetimeValueRial: string;
      }>();

    if (!row) {
      return null;
    }
    return {
      clientId: row.clientId,
      name: row.name,
      phone: row.phone,
      visits: Number(row.visits),
      completed: Number(row.completed),
      noShows: Number(row.noShows),
      cancellations: Number(row.cancellations),
      firstVisitAt: row.firstVisitAt,
      lastVisitAt: row.lastVisitAt,
      lifetimeValueRial: Number(row.lifetimeValueRial),
    };
  }

  /**
   * This client's booking history with this provider, newest first (B5).
   * Bounded rather than paginated: a CRM detail panel shows a recent history,
   * and a provider who needs the full record has the reservations list.
   */
  listProviderClientHistory(
    providerId: string,
    clientId: string,
    limit: number,
  ): Promise<Reservation[]> {
    return this.repo.find({
      where: { providerId, clientId },
      // `client` is loaded even though the caller already knows who this is:
      // the rows are rendered through the shared ProviderReservationResponse,
      // which reads `reservation.client` for the name and the contact-exchange
      // check. Hand-building a lighter shape here would be a second
      // "reservation as the provider sees it" to keep in step with the first.
      relations: { lineItems: true, client: true },
      order: { startTime: 'DESC' },
      take: limit,
    });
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
