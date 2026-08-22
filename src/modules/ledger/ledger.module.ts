import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LedgerAccount } from './entities/ledger-account.entity';
import { LedgerTransaction } from './entities/ledger-transaction.entity';
import { LedgerPosting } from './entities/ledger-posting.entity';
import { LedgerAccountRepository } from './repositories/ledger-account.repository';
import { LedgerTransactionRepository } from './repositories/ledger-transaction.repository';
import { LedgerPostingRepository } from './repositories/ledger-posting.repository';
import { LedgerService } from './ledger.service';

/**
 * The double-entry core. Exports only LedgerService — the repositories stay
 * private so that no other module can write a balance without going through
 * the validation, idempotency and overdraft guards.
 *
 * No controller: the ledger has no public surface of its own. Wallets, payout
 * history and admin finance reporting are read through their owning modules,
 * which is where the authorization rules for them live.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([LedgerAccount, LedgerTransaction, LedgerPosting]),
  ],
  providers: [
    LedgerAccountRepository,
    LedgerTransactionRepository,
    LedgerPostingRepository,
    LedgerService,
  ],
  // LedgerPostingRepository is exported ONLY so WalletModule can render a
  // read-only statement. Writing still goes exclusively through
  // LedgerService — the repository has no update or delete method to abuse.
  // LedgerAccountRepository is exported for the payout run, which needs to
  // ask "whom do we owe?" — a read. Writing remains LedgerService-only.
  // LedgerTransactionRepository joins the exports for the admin finance
  // drill-down (D4-T11) — a read-only listing. LedgerService remains the ONLY
  // writer of the three ledger tables; exporting a repository does not change
  // that, and nothing outside this module calls its insert path.
  exports: [
    LedgerService,
    LedgerPostingRepository,
    LedgerAccountRepository,
    LedgerTransactionRepository,
  ],
})
export class LedgerModule {}
