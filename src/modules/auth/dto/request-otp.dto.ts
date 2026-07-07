import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsString } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { AuthSubjectType } from '../../../common/enums';

/**
 * Body for POST /auth/otp/request. `phone` is only checked for presence/type
 * here — the real canonicalization (leading 0 / +98 / Persian digits → E.164)
 * and validity check happen in normalizeIranPhone() inside the service, which
 * throws the translated VALIDATION_ERROR envelope on bad input. `role`
 * doubles as the OTP purpose and the eventual JWT role; AuthSubjectType's
 * values are exactly 'client' | 'provider' | 'admin'.
 */
export class RequestOtpDto {
  @ApiProperty({
    example: '09123456789',
    description: 'Iranian mobile number.',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  phone: string;

  @ApiProperty({ enum: AuthSubjectType })
  @IsEnum(AuthSubjectType, {
    message: i18nValidationMessage('validation.enum'),
  })
  role: AuthSubjectType;
}
