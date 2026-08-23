import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { PaymentStatus } from '../../../common/enums';

/**
 * Query for GET /admin/payments.
 *
 * Answers with AdminPaymentResponse rather than PaymentResponse — the client
 * facing DTO must not carry the other party's phone number or a refund
 * ledger, and this route is the only one entitled to either.
 */
export class ListAdminPaymentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PaymentStatus })
  @IsOptional()
  @IsEnum(PaymentStatus, { message: i18nValidationMessage('validation.enum') })
  status?: PaymentStatus;

  @ApiPropertyOptional({
    description: 'ISO 8601 instant, inclusive lower bound (by createdAt).',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  from?: string;

  @ApiPropertyOptional({
    description: 'ISO 8601 instant, inclusive upper bound (by createdAt).',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  to?: string;

  @ApiPropertyOptional({
    description:
      'Find one payment: a client mobile by PREFIX, or a gateway reference or reservation id EXACTLY. An operator arrives at this screen holding a phone number, not a UUID.',
  })
  @IsOptional()
  @IsString()
  @Length(3, 64)
  // Digits, +, and hyphens for a phone; hex and hyphens for a uuid; the
  // alphanumerics a gateway authority is made of. Excluding `%` and `_`
  // matters: they are LIKE metacharacters, and a bare `%` would match every
  // payment on the platform through the phone-prefix branch.
  @Matches(/^[A-Za-z0-9+-]+$/, {
    message: i18nValidationMessage('validation.pattern'),
  })
  q?: string;
}
