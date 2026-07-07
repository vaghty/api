import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OtpCode } from './entities/otp-code.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { OtpCodeRepository } from './repositories/otp-code.repository';
import { RefreshTokenRepository } from './repositories/refresh-token.repository';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { OtpThrottlerGuard } from '../../common/guards/otp-throttler.guard';
import { ClientsModule } from '../clients/clients.module';
import { ProvidersModule } from '../providers/providers.module';
import { AdminModule } from '../admin/admin.module';
import { NotificationsModule } from '../notifications/notifications.module';

/**
 * The passwordless auth module. It owns otp_codes and refresh_tokens, and
 * composes the subject repositories (clients/providers/admin) and the
 * notifications facade to turn an OTP into a session for any of the three
 * roles. JwtModule and ThrottlerModule are both registered globally in
 * app.module, so this module consumes JwtService and the throttler storage via
 * DI without re-importing them. The repository exports are kept so later
 * modules (e.g. a future admin session view) can depend on them.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([OtpCode, RefreshToken]),
    ClientsModule,
    ProvidersModule,
    AdminModule,
    NotificationsModule,
  ],
  controllers: [AuthController],
  providers: [
    OtpCodeRepository,
    RefreshTokenRepository,
    OtpService,
    AuthService,
    OtpThrottlerGuard,
  ],
  exports: [OtpCodeRepository, RefreshTokenRepository],
})
export class AuthModule {}
