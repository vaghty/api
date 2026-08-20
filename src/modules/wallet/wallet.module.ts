import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { WalletService } from './wallet.service';
import { WalletController } from './wallet.controller';

/**
 * Wallets are a VIEW over the ledger, not a store of their own — this module
 * owns no entity and no table. Its whole job is to present two ledger account
 * kinds in the shape a client or provider expects to read them.
 */
@Module({
  imports: [LedgerModule],
  controllers: [WalletController],
  providers: [WalletService],
  exports: [WalletService],
})
export class WalletModule {}
