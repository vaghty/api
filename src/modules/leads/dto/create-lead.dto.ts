import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { LeadSource, LeadTopic } from '../../../common/enums';

/**
 * Body for POST /public/leads.
 *
 * `phone` is checked only for presence/type here. The real canonicalisation
 * (leading 0 / +98 / Persian digits → E.164) and validity check happen in
 * normalizeIranPhone() inside the service, which throws the translated
 * VALIDATION_ERROR envelope on bad input — the same split RequestOtpDto uses,
 * and for the same reason: there is one definition of "an Iranian mobile" in
 * this codebase and it is not a regex copy-pasted into a decorator.
 */
export class CreateLeadDto {
  @ApiProperty({ example: 'سارا احمدی', minLength: 2, maxLength: 60 })
  @IsString({ message: i18nValidationMessage('validation.string') })
  // Two decorators rather than @Length(2, 60): @Length reports whichever bound
  // failed using `constraints.0`, which is the MINIMUM — so a one-character
  // name came back as «name باید حداکثر 2 کاراکتر باشد» ("at most 2
  // characters"), telling the user the opposite of the rule they broke.
  @MinLength(2, { message: i18nValidationMessage('validation.minLength') })
  @MaxLength(60, { message: i18nValidationMessage('validation.maxLength') })
  name: string;

  @ApiProperty({ example: '09123456789', description: 'Iranian mobile number.' })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  phone: string;

  @ApiProperty({ enum: LeadTopic })
  @IsEnum(LeadTopic, { message: i18nValidationMessage('validation.enum') })
  topic: LeadTopic;

  @ApiPropertyOptional({ enum: LeadSource, default: LeadSource.INVESTORS_PAGE })
  @IsOptional()
  @IsEnum(LeadSource, { message: i18nValidationMessage('validation.enum') })
  source?: LeadSource;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(500, { message: i18nValidationMessage('validation.maxLength') })
  message?: string;

  /**
   * Honeypot. A real browser leaves it empty because it is visually hidden and
   * out of the tab order; a bot fills every field it can see in the DOM.
   *
   * Declared but NOT validated here, deliberately. It was an `@IsEmpty()` rule,
   * which worked — and answered with
   * `details: ["قالب website نامعتبر است."]`, naming the trap in the response.
   * A scraper that is told which field failed simply stops filling that one,
   * which is the whole trick undone by its own error message.
   *
   * LeadsService checks it instead and throws a bare VALIDATION_ERROR with no
   * `details`, indistinguishable from any other malformed body.
   */
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  website?: string;
}
