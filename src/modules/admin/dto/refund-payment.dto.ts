import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/** Body for POST /admin/payments/:id/refund. */
export class RefundPaymentDto {
  @ApiPropertyOptional({
    description:
      'Amount in Rial. Omit to refund everything still refundable on this ' +
      'payment.',
  })
  @IsOptional()
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(1, { message: i18nValidationMessage('validation.min') })
  amountRial?: number;

  @ApiPropertyOptional({ description: 'Why, for the audit trail.' })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  reason?: string;
}
