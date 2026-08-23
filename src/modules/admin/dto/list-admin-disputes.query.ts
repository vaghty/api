import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { DisputeStatus } from '../../../common/enums';

/**
 * Query for GET /admin/disputes.
 *
 * The endpoint shipped with no query beyond pagination and a repository that
 * hard-coded `status = OPEN`, which made four fields of AdminDisputeResponse
 * — `status`, `resolution`, `resolvedAt`, `resolutionNote` — structurally
 * unreachable: the only producer could never emit anything but open/null.
 *
 * The practical consequence was worse than the cosmetic one. Resolving a
 * dispute made its row disappear with no view anywhere in the product able to
 * say what had been decided, by whom, or why — a money decision that is
 * write-only. This filter is what makes the resolved half readable.
 *
 * Absent still means OPEN. That is the queue an admin opens this screen to
 * work, and defaulting to "everything" would put the pending decisions behind
 * a filter change every single time.
 */
export class ListAdminDisputesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: DisputeStatus,
    description:
      'Which half of the queue. Omit for `open` — the work waiting, which is what this screen is for.',
  })
  @IsOptional()
  @IsEnum(DisputeStatus, { message: i18nValidationMessage('validation.enum') })
  status?: DisputeStatus;
}
