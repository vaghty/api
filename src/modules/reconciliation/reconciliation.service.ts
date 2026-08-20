import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DateTime } from 'luxon';
import {
  PAYOUT_GATEWAY,
  PayoutPort,
} from '../../common/interfaces/payout.port';
import { LedgerService } from '../ledger/ledger.service';
import { ReconciliationRunRepository } from './repositories/reconciliation-run.repository';
import {
  FinanceReportRepository,
  LiabilitySnapshot,
} from './repositories/finance-report.repository';
import { ReconciliationRun } from './entities/reconciliation-run.entity';
import { ReconciliationStatus } from '../../common/enums';

/**
 * Tolerance is zero.
 *
 * There is a temptation to allow "a few Rial" of drift for rounding. Resist
 * it: every amount in this system is an integer Rial, every split is
 * computed to the Rial, and the ledger is required to sum to zero exactly.
 * A one-Rial difference is not rounding — it is a bug, and a threshold would
 * hide the small version of the bug until it grew.
 */
const TOLERANCE_RIAL = 0;

export interface ReconciliationOutcome {
  readonly run: ReconciliationRun;
  readonly matched: boolean;
}

/**
 * The nightly proof that the books are honest.
 *
 * Two independent checks, deliberately kept separate:
 *
 *  1. **External** — does Vandar's balance equal our CASH_VANDAR account?
 *     Catches money that moved without us knowing, or that we recorded as
 *     moved when it did not.
 *  2. **Internal** — do the ledger's own invariants hold? Catches a bug in
 *     our code long before it becomes a discrepancy with the outside world.
 *
 * The second runs even when the first cannot reach the gateway, because a
 * network outage is no reason to stop checking our own arithmetic.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly runs: ReconciliationRunRepository,
    private readonly ledger: LedgerService,
    private readonly finance: FinanceReportRepository,
    @Optional()
    @Inject(PAYOUT_GATEWAY)
    private readonly gateway: PayoutPort | null,
  ) {}

  /**
   * Reconcile one day. Idempotent per date: re-running overwrites that day's
   * verdict rather than accumulating rows, so a retried job or a manual
   * re-check after fixing something both leave exactly one answer per day.
   */
  async reconcile(now = new Date()): Promise<ReconciliationOutcome> {
    const runDate = DateTime.fromJSDate(now)
      .setZone('Asia/Tehran')
      .toISODate() as string;

    const existing = await this.runs.findByDate(runDate);
    const run =
      existing ??
      (await this.runs.insert({
        runDate,
        status: ReconciliationStatus.PENDING,
      }));

    const [liabilities, invariants, stranded, gatewayBalance] =
      await Promise.all([
        this.finance.liabilities(),
        this.ledger.checkInvariants(),
        this.finance.findStrandedEscrow(),
        this.readGatewayBalance(),
      ]);

    const ledgerCashRial = liabilities.cashVandarRial;
    const difference =
      gatewayBalance === null ? null : gatewayBalance - ledgerCashRial;

    const status = this.verdict(difference, invariants.healthy, stranded);

    await this.runs.update(run.id, {
      status,
      ledgerCashRial,
      gatewayBalanceRial: gatewayBalance,
      differenceRial: difference,
      escrowOutstandingRial: liabilities.escrowOutstandingRial,
      clientLiabilityRial: liabilities.clientLiabilityRial,
      providerLiabilityRial: liabilities.providerLiabilityRial,
      invariantsHealthy: invariants.healthy,
      findings: {
        globalPostingSumRial: invariants.globalPostingSumRial,
        unbalancedTransactionIds: invariants.unbalancedTransactionIds,
        driftedAccounts: invariants.driftedAccounts,
        strandedEscrow: stranded,
        providerDebitRial: liabilities.providerDebitRial,
      },
      completedAt: new Date(),
    });

    this.report(runDate, status, difference, invariants.healthy, stranded);

    const updated = await this.runs.findByDate(runDate);
    return {
      run: updated ?? run,
      matched: status === ReconciliationStatus.MATCHED,
    };
  }

  /** Current liabilities, for the admin finance dashboard. */
  liabilities(): Promise<LiabilitySnapshot> {
    return this.finance.liabilities();
  }

  listRecent(limit = 30): Promise<ReconciliationRun[]> {
    return this.runs.listRecent(limit);
  }

  /** For the readiness probe: how long since the books last provably agreed. */
  async lastMatched(): Promise<{ runDate: string; ageHours: number } | null> {
    const last = await this.runs.findLastMatched();
    if (!last) {
      return null;
    }
    const completed = last.completedAt ?? last.createdAt;
    return {
      runDate: last.runDate,
      ageHours: Math.floor((Date.now() - completed.getTime()) / 3_600_000),
    };
  }

  private async readGatewayBalance(): Promise<number | null> {
    if (!this.gateway) {
      return null;
    }
    try {
      const balance = await this.gateway.balance();
      return balance?.totalRial ?? null;
    } catch (error) {
      this.logger.warn(
        `Could not read the gateway balance: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private verdict(
    difference: number | null,
    invariantsHealthy: boolean,
    stranded: unknown[],
  ): ReconciliationStatus {
    if (!invariantsHealthy || stranded.length > 0) {
      // Our own books are wrong. That is a mismatch regardless of what
      // Vandar says, and agreeing with the gateway by luck does not fix it.
      return ReconciliationStatus.MISMATCH;
    }
    if (difference === null) {
      return ReconciliationStatus.UNAVAILABLE;
    }
    return Math.abs(difference) <= TOLERANCE_RIAL
      ? ReconciliationStatus.MATCHED
      : ReconciliationStatus.MISMATCH;
  }

  private report(
    runDate: string,
    status: ReconciliationStatus,
    difference: number | null,
    invariantsHealthy: boolean,
    stranded: unknown[],
  ): void {
    if (status === ReconciliationStatus.MATCHED) {
      this.logger.log(`Reconciliation ${runDate}: books agree to the Rial.`);
      return;
    }
    if (status === ReconciliationStatus.UNAVAILABLE) {
      this.logger.warn(
        `Reconciliation ${runDate}: gateway balance unavailable; ledger invariants pass. ` +
          `This proves nothing about the cash pool — investigate if it repeats.`,
      );
      return;
    }
    // Loud on purpose. Nothing is auto-corrected: which side is wrong decides
    // the fix, and a plug entry would destroy the evidence.
    this.logger.error(
      `RECONCILIATION MISMATCH ${runDate}: difference=${difference ?? 'unknown'} Rial, ` +
        `invariants=${invariantsHealthy ? 'ok' : 'FAILED'}, stranded escrow=${stranded.length}. ` +
        `No automatic correction has been made (docs/vandar.md §11.3).`,
    );
  }
}
