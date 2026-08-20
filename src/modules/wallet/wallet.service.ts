import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { LedgerService } from '../ledger/ledger.service';
import { LedgerAccountKind, LedgerOwnerType } from '../../common/enums';
import { LedgerPostingRepository } from '../ledger/repositories/ledger-posting.repository';

/**
 * A thin, deliberately boring facade over the ledger.
 *
 * There is no wallet table. A wallet IS a ledger account — `CLIENT_WALLET` or
 * `PROVIDER_WALLET` keyed to its owner — so a balance cannot drift from the
 * entries that produced it, and every movement is already double-entry and
 * attributable.
 *
 * The previous generation modelled wallets as their own table with a
 * signed-entry log beside it (docs/api-gap.md §3.4). That was a second,
 * parallel bookkeeping system that could disagree with the first, and it
 * never shipped. Deleting it in favour of one ledger removes a whole class of
 * reconciliation bug rather than fixing it.
 *
 * The asymmetry between the two wallet kinds is intentional and enforced at
 * the account level, not here: a provider may go negative (compensation
 * charges, refunds landing after payout), a client never can.
 */
@Injectable()
export class WalletService {
  constructor(
    private readonly ledger: LedgerService,
    private readonly postings: LedgerPostingRepository,
  ) {}

  getClientBalance(clientId: string, em?: EntityManager): Promise<number> {
    return this.ledger.getWalletBalance(
      LedgerAccountKind.CLIENT_WALLET,
      clientId,
      em,
    );
  }

  getProviderBalance(providerId: string, em?: EntityManager): Promise<number> {
    return this.ledger.getWalletBalance(
      LedgerAccountKind.PROVIDER_WALLET,
      providerId,
      em,
    );
  }

  /**
   * Statement for one wallet. Returns an empty page rather than failing when
   * the account has never been used — a client who has never had a refund has
   * an empty wallet, not a missing one.
   */
  async getStatement(
    ownerType: LedgerOwnerType.CLIENT | LedgerOwnerType.PROVIDER,
    ownerId: string,
    page: number,
    limit: number,
  ) {
    const kind =
      ownerType === LedgerOwnerType.CLIENT
        ? LedgerAccountKind.CLIENT_WALLET
        : LedgerAccountKind.PROVIDER_WALLET;

    const accounts = await this.ledger.listAccountsForOwner(ownerType, ownerId);
    const wallet = accounts.find((account) => account.kind === kind);
    if (!wallet) {
      return { balanceRial: 0, rows: [] as never[], total: 0 };
    }

    const [rows, total] = await this.postings.listByAccountPaged(
      wallet.id,
      page,
      limit,
    );
    return { balanceRial: wallet.balanceRial, rows, total };
  }
}
