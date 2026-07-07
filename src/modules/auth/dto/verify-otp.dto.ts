import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { RequestOtpDto } from './request-otp.dto';

/**
 * Body for POST /auth/otp/verify — the same phone + role as the request, plus
 * the code the user typed. The length bounds are deliberately loose (4–8): the
 * authoritative check is the constant-time hash compare in OtpService, not this
 * DTO. Bounds only reject obvious garbage cheaply before a DB lookup, and stay
 * tolerant of a future OTP_LENGTH change without a DTO edit.
 */
export class VerifyOtpDto extends RequestOtpDto {
  @ApiProperty({ example: '04821', description: 'The numeric OTP code.' })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  @MinLength(4, { message: i18nValidationMessage('validation.minLength') })
  @MaxLength(8, { message: i18nValidationMessage('validation.maxLength') })
  code: string;
}
