import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OtpCode } from './entities/otp-code.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { OtpCodeRepository } from './repositories/otp-code.repository';
import { RefreshTokenRepository } from './repositories/refresh-token.repository';

/**
 * Phase 2 slice: owns otp_codes and refresh_tokens, exposing only the
 * repository layer. Phase 5 extends this SAME file with AuthController,
 * AuthService, OtpService, and imports of ClientsModule/ProvidersModule/
 * AdminModule — deliberately not added yet, since nothing consumes them
 * until the auth service exists.
 */
@Module({
  imports: [TypeOrmModule.forFeature([OtpCode, RefreshToken])],
  providers: [OtpCodeRepository, RefreshTokenRepository],
  exports: [OtpCodeRepository, RefreshTokenRepository],
})
export class AuthModule {}
