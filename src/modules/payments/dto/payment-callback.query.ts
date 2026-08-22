import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query params on the gateway's redirect target, GET|POST
 * /payments/callback/:gateway.
 *
 * ── WHY EVERY FIELD IS OPTIONAL ───────────────────────────────────────────
 *
 * Gateways do not agree on names, and this DTO used to require Zarinpal's
 * exactly: `Authority` and `Status`. Vandar returns
 * `?token=…&payment_status=OK|FAILED` (docs/vandar.md §4.2), so a real Vandar
 * callback failed validation with a 400 — and a 400 on a redirect target is
 * the worst possible failure here, because the payer's money has already
 * moved and they are looking at an error page instead of their booking.
 *
 * So both spellings are accepted and normalised, and a callback carrying
 * neither resolves to "unknown reference", which redirects to the failure page
 * rather than throwing. A redirect target must always redirect.
 *
 * Casing matches each gateway's wire format verbatim. None of it is trusted:
 * the reference is only a lookup key, and the status can do nothing but close
 * an abandoned checkout — see `PaymentsService.settleCallback`.
 */
export class PaymentCallbackQueryDto {
  /** Vandar. */
  @ApiPropertyOptional({ example: 'a1b2c3d4e5f6' })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  token?: string;

  /** Vandar. `OK` or `FAILED`. */
  @ApiPropertyOptional({ enum: ['OK', 'FAILED'] })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsIn(['OK', 'FAILED'], { message: i18nValidationMessage('validation.enum') })
  payment_status?: string;

  /** Zarinpal. */
  @ApiPropertyOptional({ example: 'A00000000000000000000000000012345678' })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  Authority?: string;

  /** Zarinpal. `OK` or `NOK`. */
  @ApiPropertyOptional({ enum: ['OK', 'NOK'] })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsIn(['OK', 'NOK'], { message: i18nValidationMessage('validation.enum') })
  Status?: string;
}

/**
 * The gateway's handle for this attempt, whichever name it arrived under.
 *
 * Empty string when neither is present, which `settleCallback` resolves to
 * `unknown` — deliberately not an exception, because this runs on a redirect
 * target that must always end in a redirect.
 */
export function callbackReference(query: PaymentCallbackQueryDto): string {
  return query.token ?? query.Authority ?? '';
}

/**
 * The browser-supplied outcome hint, normalised to `OK` / not-`OK`.
 *
 * Absent is treated as `OK`, so the gateway gets asked directly. That is the
 * safe default in both directions: verifying a payment that was never made
 * returns a failure and costs one API call, whereas skipping verification on a
 * payment that WAS made loses the money.
 */
export function callbackStatus(query: PaymentCallbackQueryDto): string {
  return query.payment_status ?? query.Status ?? 'OK';
}
