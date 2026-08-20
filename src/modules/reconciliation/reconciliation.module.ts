import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReconciliationRun } from './entities/reconciliation-run.entity';
import { ReconciliationRunRepository } from './repositories/reconciliation-run.repository';
import { FinanceReportRepository } from './repositories/finance-report.repository';
import { ReconciliationService } from './reconciliation.service';
import { FinanceController } from './finance.controller';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsModule } from '../payments/payments.module';

/**
 * The nightly proof that the books are honest, plus the admin finance
 * surface that reads off the same numbers.
 *
 * Imports PaymentsModule for the PAYOUT_GATEWAY binding — the reconciler
 * needs to ask Vandar what it thinks the balance is, and that provider lives
 * with the other gateway adapters rather than being re-registered here.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ReconciliationRun]),
    LedgerModule,
    forwardRef(() => PaymentsModule),
  ],
  controllers: [FinanceController],
  providers: [
    ReconciliationRunRepository,
    FinanceReportRepository,
    ReconciliationService,
  ],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
