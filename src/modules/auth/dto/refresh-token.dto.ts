import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Body for POST /auth/refresh AND POST /auth/logout — both carry exactly one
 * field, the raw (unhashed) refresh token the client was handed at
 * verification. One DTO serves both since the shapes are identical; the two
 * routes differ only in what the service does with the token (rotate vs revoke).
 */
export class RefreshTokenDto {
  @ApiProperty({
    description: 'The raw refresh token issued at OTP verification.',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  refreshToken: string;
}
