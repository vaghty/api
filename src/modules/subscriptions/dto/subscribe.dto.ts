import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { SubscriptionPlanCode } from '../../../common/enums';

export class SubscribeDto {
  @ApiProperty({ enum: SubscriptionPlanCode })
  @IsEnum(SubscriptionPlanCode, {
    message: i18nValidationMessage('validation.enum'),
  })
  planCode: SubscriptionPlanCode;
}
