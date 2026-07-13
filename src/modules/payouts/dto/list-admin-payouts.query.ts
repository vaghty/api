import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PayoutPeriodDto } from './payout-period.dto';
import { PayoutStatus } from '../../../common/enums';

/**
 * Query for GET /admin/payouts — an admin previewing what a period's
 * aggregation produced (or would produce) before transferring money.
 * Deliberately unpaginated: one period's worth of payouts is a bounded,
 * human-reviewable batch, unlike a provider's whole payout history.
 */
export class ListAdminPayoutsQueryDto extends PayoutPeriodDto {
  @ApiPropertyOptional({ enum: PayoutStatus })
  @IsOptional()
  @IsEnum(PayoutStatus, { message: i18nValidationMessage('validation.enum') })
  status?: PayoutStatus;
}
