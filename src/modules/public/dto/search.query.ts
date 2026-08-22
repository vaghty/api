import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import {
  SEARCH_SORTS,
  SearchSort,
} from '../../providers/repositories/provider.repository';

/** Beyond this a "nearby" search is not nearby, and the box stops narrowing anything. */
export const MAX_SEARCH_RADIUS_KM = 50;

/** The radius applied when a point is given without one. */
export const DEFAULT_SEARCH_RADIUS_KM = 10;

/**
 * `GET /public/search` — the discovery query.
 *
 * ── THIS IS AN UNAUTHENTICATED ENUMERATION SURFACE ────────────────────────
 *
 * Every bound here exists because of that, not for tidiness. `limit`
 * inherits PaginationQueryDto's hard ceiling of 100; `radiusKm` is capped so
 * a caller cannot ask for the whole country in one page and walk it; `q` has
 * both a floor and a ceiling — a floor because a one-character query matches
 * a large fraction of the directory and is not a search anyone means, and a
 * ceiling because an unbounded string reaching an ILIKE pattern is a way to
 * make the database do arbitrary work per request. The controller adds the
 * rate limit on top.
 *
 * ── lat/lng ARRIVE TOGETHER OR NOT AT ALL ─────────────────────────────────
 *
 * Enforced in the service, not here: class-validator can express "this field
 * is valid" far more easily than "these two fields agree", and a
 * cross-field rule written as a custom decorator would be one more place the
 * pairing could be got wrong. Half a coordinate is rejected as
 * VALIDATION_ERROR — the same rule `CHK_providers_geo_pair` enforces on the
 * stored side.
 */
export class SearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    minLength: 2,
    maxLength: 80,
    description: 'Free text over the business name and bio.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MinLength(2, { message: i18nValidationMessage('validation.minLength') })
  @MaxLength(80, { message: i18nValidationMessage('validation.maxLength') })
  q?: string;

  @ApiPropertyOptional({
    maxLength: 80,
    description: 'City name. Matched case- and whitespace-insensitively.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(80, { message: i18nValidationMessage('validation.maxLength') })
  city?: string;

  @ApiPropertyOptional({
    description:
      'Vertical slug, from GET /public/verticals. Not validated against a ' +
      'fixed list here — the list is data, so an unknown slug is a search ' +
      'that matches nothing, not a 400.',
    maxLength: 30,
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(30, { message: i18nValidationMessage('validation.maxLength') })
  vertical?: string;

  @ApiPropertyOptional({ description: 'Search origin latitude, WGS-84.' })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude({ message: i18nValidationMessage('validation.pattern') })
  lat?: number;

  @ApiPropertyOptional({ description: 'Search origin longitude, WGS-84.' })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude({ message: i18nValidationMessage('validation.pattern') })
  lng?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_SEARCH_RADIUS_KM,
    default: DEFAULT_SEARCH_RADIUS_KM,
    description:
      'Kilometres from lat/lng. Ignored without a point. Applied as an ' +
      'exact great-circle distance, not as the bounding box used to narrow ' +
      'the candidates.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: i18nValidationMessage('validation.pattern') })
  @Min(1, { message: i18nValidationMessage('validation.min') })
  @Max(MAX_SEARCH_RADIUS_KM, { message: i18nValidationMessage('validation.max') })
  radiusKm?: number;

  @ApiPropertyOptional({
    enum: SEARCH_SORTS,
    default: 'relevance',
    description:
      '`relevance` falls back to distance when there is no `q` but there is ' +
      'a point, and to newest when there is neither — there is nothing to be ' +
      'relevant to.',
  })
  @IsOptional()
  @IsIn(SEARCH_SORTS, { message: i18nValidationMessage('validation.enum') })
  sort: SearchSort = 'relevance';
}
