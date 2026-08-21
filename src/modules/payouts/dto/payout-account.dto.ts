import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { ProviderPayoutAccount } from '../entities/provider-payout-account.entity';

export class RegisterPayoutAccountDto {
  @ApiProperty({ example: 'IR260620000000203443585001' })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @Matches(/^IR[\s\d]{24,30}$/i, {
    message: i18nValidationMessage('validation.pattern'),
  })
  iban: string;

  @ApiPropertyOptional({
    example: '0123456789',
    description:
      'Checked against the account holder. Strongly recommended: without it ' +
      'only the IBAN’s existence is confirmed, not whose it is.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(20, { message: i18nValidationMessage('validation.maxLength') })
  nationalCode?: string;
}

export class PayoutAccountResponse {
  @ApiProperty() iban: string;

  @ApiProperty({
    type: String,
    description: 'Whom the bank says the account belongs to.',
    nullable: true,
  })
  ownerName: string | null;

  @ApiProperty({ type: String, nullable: true }) bankName: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'No payout can be made until this is set.',
    nullable: true,
  })
  verifiedAt: Date | null;

  @ApiProperty({
    type: String,
    description: 'Why the last check failed, if it did.',
    nullable: true,
  })
  verificationError: string | null;

  static fromEntity(entity: ProviderPayoutAccount): PayoutAccountResponse {
    return {
      iban: entity.iban,
      ownerName: entity.ownerName,
      bankName: entity.bankName,
      verifiedAt: entity.verifiedAt,
      verificationError: entity.verificationError,
    };
  }
}
