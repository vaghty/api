import { ApiProperty } from '@nestjs/swagger';
import { LedgerAccount } from '../../ledger/entities/ledger-account.entity';
import { LedgerTransaction } from '../../ledger/entities/ledger-transaction.entity';
import {
  LedgerAccountKind,
  LedgerAccountType,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../../common/enums';

/**
 * The admin finance drill-down (D4-T11): the double-entry ledger, readable.
 *
 * Read-only, and structurally so — there is no admin route that posts,
 * adjusts, or corrects an entry. `LedgerService.post()` is the only writer of
 * these three tables, and it is reached through business operations that
 * carry a reason. An "admin adjustment" endpoint would be a way to move money
 * with no cause attached to it, which is exactly what a ledger exists to
 * prevent; a genuine correction is a MANUAL_ADJUSTMENT transaction posted by
 * an operation, not a value typed over a balance.
 */
export class LedgerAccountResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: LedgerAccountKind }) kind: LedgerAccountKind;

  @ApiProperty({
    enum: LedgerAccountType,
    description:
      'Decides the SIGN CONVENTION: assets and expenses increase with ' +
      'positive postings, liabilities and revenue with negative ones.',
  })
  type: LedgerAccountType;

  @ApiProperty({ enum: LedgerOwnerType }) ownerType: LedgerOwnerType;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for the platform singletons (cash, revenue, expense lines).',
  })
  ownerId: string | null;

  @ApiProperty({ description: 'Accounting-signed, in Rial. Not flipped for readability.' })
  balanceRial: number;

  @ApiProperty({
    description:
      'Whether this account may go below zero. True for provider wallets, ' +
      'which can carry a real debt; never for client wallets.',
  })
  allowNegative: boolean;

  static fromEntity(account: LedgerAccount): LedgerAccountResponse {
    return {
      id: account.id,
      kind: account.kind,
      type: account.type,
      ownerType: account.ownerType,
      ownerId: account.ownerId,
      balanceRial: account.balanceRial,
      allowNegative: account.allowNegative,
    };
  }
}

export class LedgerPostingResponse {
  @ApiProperty() id: string;
  @ApiProperty() accountId: string;

  @ApiProperty({
    description:
      'Accounting-signed, in Rial. The legs of one transaction sum to zero — ' +
      'a deferred constraint in the database enforces it, so a row here that ' +
      'does not balance cannot exist.',
  })
  amountRial: number;
}

export class LedgerTransactionResponse {
  @ApiProperty() id: string;

  @ApiProperty({
    enum: LedgerTransactionKind,
    description: 'What this entry represents, and the audit label to read it by.',
  })
  kind: LedgerTransactionKind;

  @ApiProperty({ type: String, nullable: true }) reservationId: string | null;

  @ApiProperty({ type: String, nullable: true }) paymentId: string | null;

  @ApiProperty({ format: 'date-time' }) occurredAt: Date;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Free-text note written by whatever operation posted this.',
  })
  description: string | null;

  @ApiProperty({
    type: () => LedgerPostingResponse,
    isArray: true,
    description:
      'Every leg of the entry. Present because a transaction without its ' +
      'postings tells an operator that something happened and not what moved.',
  })
  postings: LedgerPostingResponse[];

  /** Requires the `postings` relation to be loaded. */
  static fromEntity(
    transaction: LedgerTransaction,
  ): LedgerTransactionResponse {
    return {
      id: transaction.id,
      kind: transaction.kind,
      reservationId: transaction.reservationId,
      paymentId: transaction.paymentId,
      occurredAt: transaction.occurredAt,
      description: transaction.description,
      postings: (transaction.postings ?? []).map((posting) => ({
        id: posting.id,
        accountId: posting.accountId,
        amountRial: posting.amountRial,
      })),
    };
  }
}
