import { ApiProperty } from '@nestjs/swagger';
import { LedgerPosting } from '../../ledger/entities/ledger-posting.entity';

export class WalletBalanceResponse {
  @ApiProperty({ description: 'Spendable balance in Rial.' })
  balanceRial: number;

  @ApiProperty({
    description:
      'Whether this balance may go below zero. True only for providers, who ' +
      'can carry a genuine debt after a compensation charge.',
  })
  canGoNegative: boolean;
}

export class WalletEntryResponse {
  @ApiProperty() id: string;

  @ApiProperty({
    description:
      'Signed change to the balance in Rial: positive credited, negative spent.',
  })
  amountRial: number;

  @ApiProperty({ description: 'What caused the movement.' })
  reason: string;

  @ApiProperty({ type: String, nullable: true })
  reservationId: string | null;

  @ApiProperty() occurredAt: Date;

  /**
   * Requires the `transaction` relation to be loaded. The stored posting is
   * accounting-signed; a wallet is a liability account, so its natural
   * movement is the opposite sign — flipped here so the statement reads the
   * way a person expects rather than the way a ledger does.
   */
  static fromPosting(posting: LedgerPosting): WalletEntryResponse {
    return {
      id: posting.id,
      amountRial: -posting.amountRial,
      reason: posting.transaction?.kind ?? 'unknown',
      reservationId: posting.transaction?.reservationId ?? null,
      occurredAt: posting.transaction?.occurredAt ?? posting.createdAt,
    };
  }
}
