import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../../common/enums';

/** Filters for the finance drill-down's account list. */
export class ListLedgerAccountsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: LedgerAccountKind })
  @IsOptional()
  @IsEnum(LedgerAccountKind, {
    message: i18nValidationMessage('validation.enum'),
  })
  kind?: LedgerAccountKind;

  @ApiPropertyOptional({ enum: LedgerOwnerType })
  @IsOptional()
  @IsEnum(LedgerOwnerType, { message: i18nValidationMessage('validation.enum') })
  ownerType?: LedgerOwnerType;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The client, provider or reservation the account belongs to.',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nValidationMessage('validation.pattern') })
  ownerId?: string;
}

/** Filters for the finance drill-down's transaction list. */
export class ListLedgerTransactionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: LedgerTransactionKind })
  @IsOptional()
  @IsEnum(LedgerTransactionKind, {
    message: i18nValidationMessage('validation.enum'),
  })
  kind?: LedgerTransactionKind;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Every movement of money caused by one booking — the drill-down an ' +
      'operator reaches for when a provider disputes what they were paid.',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nValidationMessage('validation.pattern') })
  reservationId?: string;
}
