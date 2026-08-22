import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * What the frontend callback page sends back after the gateway returns the
 * payer to `https://vaghty.com/payment/callback`.
 *
 * Both fields arrive from the payer's own browser, so neither is trusted:
 * `token` is only a lookup key for the payment row, and `paymentStatus` can do
 * exactly one thing — mark an abandoned checkout as failed. Confirming a
 * payment requires the gateway's own server-to-server answer, always
 * (docs/vandar.md §4.2).
 */
export class VerifyPaymentDto {
  @ApiProperty({
    description:
      "The gateway's handle for the attempt. Vandar calls it `token` and " +
      'returns it on the redirect; Zarinpal calls it `Authority`. Whatever it ' +
      'is called, it is only ever used to find our own payment row.',
    example: 'a1b2c3d4e5f6',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  // Bounded because it is an untrusted string used in a WHERE clause and in
  // log lines; no gateway reference is anywhere near this long.
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  token: string;

  @ApiPropertyOptional({
    enum: ['OK', 'FAILED', 'NOK'],
    description:
      'The browser-supplied hint. `OK` means "the payer did not abandon ' +
      'checkout", nothing more — it can never cause a payment to succeed. ' +
      'Omitted, it is treated as OK and the gateway is asked directly, which ' +
      'is the safe default: verifying a payment that was never made returns ' +
      'a failure, whereas skipping verification on a payment that WAS made ' +
      'loses the money.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsIn(['OK', 'FAILED', 'NOK'], {
    message: i18nValidationMessage('validation.enum'),
  })
  paymentStatus?: string;
}
