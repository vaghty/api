import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query params on the gateway's redirect target, GET|POST
 * /payments/callback/:gateway (docs/roadmap.md §12.4). Field casing
 * (`Authority`/`Status`) matches the real gateway wire format verbatim —
 * these are never trusted directly, only used to look up the payment row and
 * decide whether to call the gateway's own server-to-server verify() before
 * anything is confirmed.
 */
export class PaymentCallbackQueryDto {
  @ApiProperty({ example: 'A00000000000000000000000000012345678' })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  Authority: string;

  @ApiProperty({ enum: ['OK', 'NOK'] })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsIn(['OK', 'NOK'], { message: i18nValidationMessage('validation.enum') })
  Status: string;
}
