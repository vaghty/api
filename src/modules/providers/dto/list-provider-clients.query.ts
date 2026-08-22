import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import {
  PROVIDER_CLIENT_SORTS,
  ProviderClientSort,
} from '../../reservations/repositories/reservation.repository';

/**
 * B4's query — the provider's CRM list.
 *
 * `sort` is a closed set validated as one because it becomes an ORDER BY
 * column name, which cannot be a bound parameter. The repository maps the
 * four names onto expressions rather than interpolating whatever arrives, so
 * even a value that somehow bypassed this DTO cannot reach SQL — but this is
 * where a bad one becomes a 400 instead of a crash.
 *
 * `q` is capped at 80 characters. A search term longer than a person's name
 * plus their phone number is not a search, and an unbounded string reaching
 * an ILIKE pattern is a way to make the database do arbitrary work per
 * request.
 */
export class ListProviderClientsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    maxLength: 80,
    description:
      'Case-insensitive substring match on the client name and phone. A ' +
      "provider looking someone up types the last four digits, so phone is " +
      'matched as a contains, not a prefix.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(80, { message: i18nValidationMessage('validation.maxLength') })
  q?: string;

  @ApiPropertyOptional({
    enum: PROVIDER_CLIENT_SORTS,
    default: 'recent',
    description:
      '`recent` last visit desc · `visits` visit count desc · `value` ' +
      'lifetime value desc · `name` A→Z, unnamed clients last.',
  })
  @IsOptional()
  @IsIn(PROVIDER_CLIENT_SORTS, {
    message: i18nValidationMessage('validation.enum'),
  })
  sort: ProviderClientSort = 'recent';
}
