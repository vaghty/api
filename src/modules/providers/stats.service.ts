import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { StatsCacheService } from './stats-cache.service';
import { StatsRangeQueryDto } from './dto/stats-range.query';
import {
  StatsBucket,
  StatsTimeseriesQueryDto,
} from './dto/stats-timeseries.query';
import {
  HourBucketResponse,
  StatsBreakdownResponse,
  StatsSummaryResponse,
  StatsTimeseriesPointResponse,
  StatsTimeseriesResponse,
} from './dto/stats.response';
import {
  TEHRAN_ZONE,
  tehranDateRangeToUtcInterval,
  tehranInclusiveDayCount,
} from './utils/tehran-schedule.util';
import { DomainException } from '../../common/exceptions/domain.exception';
import { ReservationStatus } from '../../common/enums';

/** The window a provider gets when they ask for none. */
export const STATS_DEFAULT_RANGE_DAYS = 30;

/**
 * A year. Wider than this and the aggregates stop being a dashboard and
 * start being a report, and the honest answer is an export rather than a
 * query that ties up a connection while a phone waits on it.
 */
export const STATS_MAX_RANGE_DAYS = 366;

/** Beyond this a "top services" list is a table, and nobody reads it. */
export const TOP_SERVICES_LIMIT = 10;

/**
 * The statuses that count as a decided outcome — the denominator both rates
 * in B1 are computed over.
 *
 * `no_show_provider` is in here and this is worth stating out loud: a
 * provider who did not turn up decided that booking's outcome as surely as
 * one who completed it, and excluding it would let a provider improve their
 * own completion rate by failing to appear. A metric that rewards the
 * behaviour it exists to detect is worse than no metric.
 *
 * `confirmed` is NOT in here — it has not happened yet. Counting future
 * bookings as failures is why a provider with one appointment booked for
 * next Tuesday would otherwise open the app to «۰٪ تکمیل».
 */
const DECIDED_STATUSES = [
  ReservationStatus.COMPLETED,
  ReservationStatus.NO_SHOW_CLIENT,
  ReservationStatus.NO_SHOW_PROVIDER,
  ReservationStatus.CANCELLED_CLIENT,
  ReservationStatus.CANCELLED_PROVIDER,
] as const;

/**
 * Provider analytics — B1 (summary), B2 (timeseries), B3 (breakdown).
 *
 * Every number on every one of these three endpoints is produced by an
 * aggregate in Postgres. Nothing here loads reservations and adds them up:
 * see the block comment over the repository's analytics section for why that
 * distinction is a correctness one and not a performance one.
 *
 * This service's actual job is the three things SQL should not do — resolve
 * the window, densify sparse results, and turn ratios into basis points —
 * plus the cache.
 */
@Injectable()
export class StatsService {
  constructor(
    private readonly reservations: ReservationRepository,
    private readonly cache: StatsCacheService,
  ) {}

  /**
   * Resolve an optional window into a concrete Tehran date range.
   *
   * Defaulting happens here rather than in the DTO because the default is
   * relative to *now*, and a class-validator default is evaluated once at
   * class definition — a server up for a week would hand every caller the
   * window that was current when it booted.
   */
  private resolveRange(
    query: StatsRangeQueryDto,
    now: DateTime = DateTime.now().setZone(TEHRAN_ZONE),
  ): { from: string; to: string; start: Date; end: Date } {
    const to = query.to ?? (now.toISODate() as string);
    const from =
      query.from ??
      (DateTime.fromISO(to, { zone: TEHRAN_ZONE })
        .minus({ days: STATS_DEFAULT_RANGE_DAYS - 1 })
        .toISODate() as string);

    const days = tehranInclusiveDayCount(from, to);
    // A backwards range lands here as a non-positive count and is rejected by
    // the same check — it needs no second error code, and quietly returning
    // an empty window for it would read as "you had no bookings".
    if (days < 1 || days > STATS_MAX_RANGE_DAYS) {
      throw new DomainException('DATE_OUT_OF_RANGE');
    }

    return { from, to, ...tehranDateRangeToUtcInterval(from, to) };
  }

  /**
   * `numerator / denominator` in basis points, rounded, with the zero
   * denominator returning 0 rather than NaN.
   *
   * Zero is the right answer here and not a papered-over error: "no bookings
   * have been decided yet" and "none of the decided bookings completed" are
   * different facts, and the response distinguishes them by also returning
   * `decidedBookings`. A NaN, by contrast, reaches JSON as `null` and every
   * consumer guesses differently at what to render.
   */
  private rateBp(numerator: number, denominator: number): number {
    if (denominator <= 0) {
      return 0;
    }
    return Math.round((numerator / denominator) * 10_000);
  }

  /** B1. */
  async getSummary(
    providerId: string,
    query: StatsRangeQueryDto,
  ): Promise<StatsSummaryResponse> {
    const range = this.resolveRange(query);
    const key = this.cache.key(providerId, 'summary', [range.from, range.to]);
    const cached = await this.cache.get<StatsSummaryResponse>(key);
    if (cached) {
      return cached;
    }

    const [counts, split] = await Promise.all([
      this.reservations.getProviderStatusCounts(providerId, range),
      this.reservations.getNewVsReturning(providerId, range),
    ]);

    const at = (status: ReservationStatus): number =>
      counts.byStatus[status] ?? 0;

    const completed = at(ReservationStatus.COMPLETED);
    const noShow = at(ReservationStatus.NO_SHOW_CLIENT);
    const cancelled =
      at(ReservationStatus.CANCELLED_CLIENT) +
      at(ReservationStatus.CANCELLED_PROVIDER);
    const decidedBookings = DECIDED_STATUSES.reduce(
      (sum, status) => sum + at(status),
      0,
    );
    const bookings = Object.values(counts.byStatus).reduce(
      (sum, value) => sum + value,
      0,
    );

    const response: StatsSummaryResponse = {
      from: range.from,
      to: range.to,
      bookings,
      decidedBookings,
      completed,
      cancelled,
      noShow,
      grossRevenueRial: counts.completedRevenueRial,
      netEarnedRial: counts.settledPayableRial,
      // Integer division, because the unit is Rial and Rial has no
      // subdivision. Rounding rather than truncating so an average of
      // 99,999.6 does not report as 99,999.
      averageTicketRial:
        completed > 0
          ? Math.round(counts.completedRevenueRial / completed)
          : 0,
      completionRateBp: this.rateBp(completed, decidedBookings),
      noShowRateBp: this.rateBp(noShow, decidedBookings),
      newClientBookings: split.newBookings,
      returningClientBookings: split.returningBookings,
    };

    await this.cache.set(key, response);
    return response;
  }

  /** B2. */
  async getTimeseries(
    providerId: string,
    query: StatsTimeseriesQueryDto,
  ): Promise<StatsTimeseriesResponse> {
    const range = this.resolveRange(query);
    const bucket = query.bucket;
    const key = this.cache.key(providerId, 'timeseries', [
      range.from,
      range.to,
      bucket,
    ]);
    const cached = await this.cache.get<StatsTimeseriesResponse>(key);
    if (cached) {
      return cached;
    }

    const rows = await this.reservations.getTimeseries(
      providerId,
      range,
      bucket,
    );
    const byBucket = new Map(rows.map((row) => [row.bucket, row]));

    const response: StatsTimeseriesResponse = {
      from: range.from,
      to: range.to,
      bucket,
      points: this.bucketStarts(range.from, range.to, bucket).map((start) => {
        const row = byBucket.get(start);
        return {
          bucket: start,
          bookings: row?.bookings ?? 0,
          completed: row?.completed ?? 0,
          revenueRial: row?.revenueRial ?? 0,
        } satisfies StatsTimeseriesPointResponse;
      }),
    };

    await this.cache.set(key, response);
    return response;
  }

  /**
   * Every bucket start in the range, in order — the spine the zero-fill hangs
   * on.
   *
   * The first bucket is the one CONTAINING `from`, not `from` itself. For
   * weeks that means the range 2026-08-05..2026-08-20 starts at Monday
   * 2026-08-03, matching what `date_trunc('week', …)` returns for those
   * rows — if it did not, the very first week's bookings would find no
   * matching point and be silently dropped from the chart.
   */
  private bucketStarts(
    from: string,
    to: string,
    bucket: StatsBucket,
  ): string[] {
    const unit = bucket === 'week' ? 'week' : 'day';
    const last = DateTime.fromISO(to, { zone: TEHRAN_ZONE }).startOf(unit);
    let cursor = DateTime.fromISO(from, { zone: TEHRAN_ZONE }).startOf(unit);

    const out: string[] = [];
    while (cursor <= last) {
      out.push(cursor.toISODate() as string);
      cursor = cursor.plus(bucket === 'week' ? { weeks: 1 } : { days: 1 });
    }
    return out;
  }

  /** B3. */
  async getBreakdown(
    providerId: string,
    query: StatsRangeQueryDto,
  ): Promise<StatsBreakdownResponse> {
    const range = this.resolveRange(query);
    const key = this.cache.key(providerId, 'breakdown', [range.from, range.to]);
    const cached = await this.cache.get<StatsBreakdownResponse>(key);
    if (cached) {
      return cached;
    }

    const [topServices, hours, counts, repeat] = await Promise.all([
      this.reservations.getTopServices(providerId, range, TOP_SERVICES_LIMIT),
      this.reservations.getHourHistogram(providerId, range),
      this.reservations.getProviderStatusCounts(providerId, range),
      this.reservations.getRepeatClientCounts(providerId, range),
    ]);

    const at = (status: ReservationStatus): number =>
      counts.byStatus[status] ?? 0;
    const decidedBookings = DECIDED_STATUSES.reduce(
      (sum, status) => sum + at(status),
      0,
    );

    const byHour = new Map(hours.map((row) => [row.hour, row.bookings]));
    const hourHistogram: HourBucketResponse[] = Array.from(
      { length: 24 },
      (_unused, hour) => ({ hour, bookings: byHour.get(hour) ?? 0 }),
    );

    const response: StatsBreakdownResponse = {
      from: range.from,
      to: range.to,
      topServices,
      hourHistogram,
      noShowRateBp: this.rateBp(
        at(ReservationStatus.NO_SHOW_CLIENT),
        decidedBookings,
      ),
      distinctClients: repeat.distinctClients,
      repeatClients: repeat.repeatClients,
      repeatClientRateBp: this.rateBp(
        repeat.repeatClients,
        repeat.distinctClients,
      ),
    };

    await this.cache.set(key, response);
    return response;
  }
}
