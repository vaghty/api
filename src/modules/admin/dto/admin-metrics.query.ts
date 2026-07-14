import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601 } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query for GET /admin/metrics. Unlike every other admin list DTO, `from`
 * and `to` are REQUIRED — ReservationRepository.getMetrics and
 * PaymentRepository.getSuccessRate both take a non-optional {from,to}, and
 * the roadmap specifies no default window. Inventing one (e.g. "last 30
 * days") would be an unstated guess, so the caller must supply both
 * explicitly.
 */
export class AdminMetricsQueryDto {
  @ApiProperty({ description: 'ISO 8601 instant, inclusive lower bound.' })
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  from: string;

  @ApiProperty({ description: 'ISO 8601 instant, exclusive upper bound.' })
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  to: string;
}
