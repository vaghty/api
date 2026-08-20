import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { PlatformSettingKey } from '../../../common/enums';

/** Query for GET /admin/settings/history. Omit `key` for the whole trail. */
export class ListSettingHistoryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PlatformSettingKey })
  @IsOptional()
  @IsEnum(PlatformSettingKey, {
    message: i18nValidationMessage('validation.enum'),
  })
  key?: PlatformSettingKey;
}
