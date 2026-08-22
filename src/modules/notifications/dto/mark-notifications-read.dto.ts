import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsOptional, IsUUID } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/** Matches PaginationQueryDto's ceiling — one page of the bell, marked read. */
export const MARK_READ_MAX_IDS = 100;

/**
 * B8's PATCH body.
 *
 * An OMITTED `ids` means "mark everything read" — the «همه را خوانده‌ام»
 * button. An empty array means "mark nothing", and is answered with 0 rather
 * than being treated as the same thing as omission: those are different
 * requests, and quietly turning a client's empty selection into a
 * mark-everything would be the worst possible way to be wrong about it.
 */
export class MarkNotificationsReadDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: MARK_READ_MAX_IDS,
    description:
      'Notifications to mark read. Omit the field entirely to mark all of ' +
      'them. Ids that are not yours simply match nothing — ownership is part ' +
      'of the WHERE clause, so this never errors and never leaks.',
  })
  @IsOptional()
  @ArrayMaxSize(MARK_READ_MAX_IDS, {
    message: i18nValidationMessage('validation.max'),
  })
  @ArrayUnique({ message: i18nValidationMessage('validation.arrayUnique') })
  @IsUUID('4', { each: true, message: i18nValidationMessage('validation.pattern') })
  ids?: string[];
}
