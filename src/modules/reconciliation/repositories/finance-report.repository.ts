import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../../common/utils/raw-result.util';
import { LedgerAccountKind } from '../../../common/enums';

export interface LiabilitySnapshot {
  readonly escrowOutstandingRial: number;
  readonly clientLiabilityRial: number;
  readonly providerLiabilityRial: number;
  readonly cashVandarRial: number;
  /** Negative provider wallets — money owed *to* us, not by us. */
  readonly providerDebitRial: number;
}

export interface RevenueLine {
  readonly kind: string;
  readonly amountRial: number;
}

export interface GmvRow {
  readonly period: string;
  readonly bookings: number;
  readonly gmvRial: number;
  readonly capturedRial: number;
  readonly commissionRial: number;
  readonly guaranteeFeeRial: number;
}

/**
 * Read-only financial aggregation straight off the ledger.
 *
 * Everything here is derived, never stored: a report that maintains its own
 * running totals is a second set of books, and two sets of books eventually
 * disagree. Slower queries are the right trade for numbers that cannot drift.
 */
@Injectable()
export class FinanceReportRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** What the platform is holding, and on whose behalf. */
  async liabilities(): Promise<LiabilitySnapshot> {
    const rows = returnedRows<{ kind: string; total: string }>(
      await this.dataSource.query(
        `SELECT kind, COALESCE(SUM(balance_rial), 0)::bigint AS total
           FROM ledger_accounts
          GROUP BY kind`,
      ),
    );
    const by = new Map(rows.map((r) => [r.kind, Number(r.total)]));

    // Provider wallets are allowed to go negative (compensation debited from
    // a provider who has already been paid out). Reporting the net would
    // understate what we owe everyone else, so the two directions are split.
    const providerRows = returnedRows<{ positive: string; negative: string }>(
      await this.dataSource.query(
        `SELECT COALESCE(SUM(CASE WHEN balance_rial > 0 THEN balance_rial ELSE 0 END), 0)::bigint AS positive,
                COALESCE(SUM(CASE WHEN balance_rial < 0 THEN -balance_rial ELSE 0 END), 0)::bigint AS negative
           FROM ledger_accounts WHERE kind = $1`,
        [LedgerAccountKind.PROVIDER_WALLET],
      ),
    );

    return {
      escrowOutstandingRial: by.get(LedgerAccountKind.ESCROW) ?? 0,
      clientLiabilityRial: by.get(LedgerAccountKind.CLIENT_WALLET) ?? 0,
      providerLiabilityRial: Number(providerRows[0]?.positive ?? 0),
      providerDebitRial: Number(providerRows[0]?.negative ?? 0),
      cashVandarRial: by.get(LedgerAccountKind.CASH_VANDAR) ?? 0,
    };
  }

  /** Revenue and expense by line, for the period. */
  async revenueByLine(from: Date, to: Date): Promise<RevenueLine[]> {
    const rows = returnedRows<{ kind: string; total: string }>(
      await this.dataSource.query(
        `SELECT a.kind AS kind,
                COALESCE(SUM(CASE WHEN a.type IN ('asset','expense') THEN p.amount_rial
                                  ELSE -p.amount_rial END), 0)::bigint AS total
           FROM ledger_postings p
           JOIN ledger_accounts a ON a.id = p.account_id
          WHERE a.type IN ('revenue', 'expense')
            AND p.created_at >= $1 AND p.created_at < $2
          GROUP BY a.kind
          ORDER BY a.kind`,
        [from, to],
      ),
    );
    return rows.map((r) => ({ kind: r.kind, amountRial: Number(r.total) }));
  }

  /**
   * GMV by month, including offline-settled remainders.
   *
   * GMV counts the *service value transacted*, which is not the same as what
   * moved through the platform — a client can pay a 30% deposit online and
   * hand over the rest in cash, and the salon still did the full job. The
   * revenue doc is explicit that both numbers matter, so both are reported.
   */
  async gmvByMonth(from: Date, to: Date): Promise<GmvRow[]> {
    const rows = returnedRows<{
      period: string;
      bookings: string;
      gmv: string;
      captured: string;
      commission: string;
      guarantee: string;
    }>(
      await this.dataSource.query(
        `SELECT to_char(date_trunc('month', r.start_time AT TIME ZONE 'Asia/Tehran'), 'YYYY-MM') AS period,
                COUNT(*)::bigint AS bookings,
                COALESCE(SUM(r.total_price_rial), 0)::bigint AS gmv,
                COALESCE(SUM(r.deposit_rial + COALESCE(r.guarantee_fee_rial, 0)), 0)::bigint AS captured,
                -- settlement_platform_fee_rial, NOT ..._commission_rial: the
                -- column has carried the Generation-2 "platform fee" name since
                -- InitialSchema, and under Generation 3 it holds the commission
                -- taken at settlement. The old name was never a real column, so
                -- this endpoint returned a 500 on every call until the Day 1
                -- smoke harness (scripts/ops/smoke-all-routes.ts) hit it.
                COALESCE(SUM(COALESCE(r.settlement_platform_fee_rial, 0)), 0)::bigint AS commission,
                COALESCE(SUM(COALESCE(r.guarantee_fee_rial, 0)), 0)::bigint AS guarantee
           FROM reservations r
          WHERE r.start_time >= $1 AND r.start_time < $2
            -- 'held', NOT 'expired'. There has never been an "expired" value in
            -- reservations_status_enum: a hold that times out is transitioned to
            -- "cancelled_client" by HoldExpiryProcessor. The original predicate
            -- therefore threw 22P02 on every call, so this endpoint had never
            -- once returned successfully before the Day 1 smoke harness.
            --
            -- "held" is the faithful modern reading of the original intent:
            -- exclude rows that are not yet real bookings. Cancelled rows are
            -- deliberately still counted, because a late cancellation forfeits a
            -- deposit, and whether that belongs in GMV is a business question for
            -- the revenue doc, not one to settle silently inside a bug fix.
            AND r.status <> 'held'
          GROUP BY 1
          ORDER BY 1`,
        [from, to],
      ),
    );
    return rows.map((r) => ({
      period: r.period,
      bookings: Number(r.bookings),
      gmvRial: Number(r.gmv),
      capturedRial: Number(r.captured),
      commissionRial: Number(r.commission),
      guaranteeFeeRial: Number(r.guarantee),
    }));
  }

  /**
   * Escrow that should be empty but is not: a reservation in a terminal
   * state whose escrow account still holds money. Each row is money stranded
   * between a client and a provider, belonging to neither.
   */
  async findStrandedEscrow(): Promise<
    Array<{ reservationId: string; balanceRial: number; status: string }>
  > {
    const rows = returnedRows<{
      owner_id: string;
      balance_rial: string;
      status: string;
    }>(
      await this.dataSource.query(
        `SELECT a.owner_id, a.balance_rial::bigint, r.status
           FROM ledger_accounts a
           JOIN reservations r ON r.id = a.owner_id
          WHERE a.kind = $1
            AND a.balance_rial <> 0
            AND r.status IN ('completed', 'cancelled_client', 'cancelled_provider',
                             'no_show_client', 'no_show_provider', 'expired')`,
        [LedgerAccountKind.ESCROW],
      ),
    );
    return rows.map((r) => ({
      reservationId: r.owner_id,
      balanceRial: Number(r.balance_rial),
      status: r.status,
    }));
  }
}
