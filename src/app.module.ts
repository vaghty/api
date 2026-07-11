import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  AcceptLanguageResolver,
  HeaderResolver,
  I18nModule,
  QueryResolver,
} from 'nestjs-i18n';
import { join } from 'node:path';
import configuration from './config/configuration';
import { configValidationSchema } from './config/validation.schema';
import { dataSourceOptions } from './database/data-source';
import { HealthController } from './health.controller';
import { CommonAuthModule } from './common/common-auth.module';
import { StorageModule } from './common/storage/storage.module';
import { ClientsModule } from './modules/clients/clients.module';
import { AdminModule } from './modules/admin/admin.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ProvidersModule } from './modules/providers/providers.module';
import { AuthModule } from './modules/auth/auth.module';
import { ReservationsModule } from './modules/reservations/reservations.module';
import { AvailabilityModule } from './modules/availability/availability.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PayoutsModule } from './modules/payouts/payouts.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: configValidationSchema,
    }),
    // Phase 3: installs I18nMiddleware globally (I18nModule is itself
    // @Global()), which populates I18nContext for the rest of a request's
    // lifetime — guards/pipes/AllExceptionsFilter read the resolved
    // language via I18nContext.current() with no DI wiring of their own.
    I18nModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        fallbackLanguage: config.get('i18n.defaultLang', 'fa'),
        loaderOptions: {
          // __dirname is dist/ at runtime — nest-cli.json's asset rule
          // copies src/i18n/**/*.json to the same relative dist/ path.
          path: join(__dirname, 'i18n'),
          watch: config.get('app.isDev'),
        },
      }),
      resolvers: [
        // Priority order — first resolver to return a supported lang wins:
        new QueryResolver(['lang']), // ?lang=en — explicit, easiest to test/curl
        new HeaderResolver(['x-lang']), // our own frontend's header
        AcceptLanguageResolver, // browser Accept-Language fallback
      ],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        ...dataSourceOptions,
        url: configService.get('database.url'),
      }),
    }),
    // ThrottlerModule is global: it registers the storage/options that
    // OtpThrottlerGuard (attached to the /auth/otp/* routes) consumes. A single
    // throttler sized for the per-IP OTP cap (an hourly window). Only the OTP
    // routes attach a throttler guard for now, so no other route is limited
    // yet — a generic app-wide default is deferred to the §G hardening pass so
    // it can be tuned without touching auth.
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            ttl: 3_600_000,
            limit: config.get<number>('throttle.otpPerIpPerHour', 20),
          },
        ],
      }),
    }),
    PassportModule,
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.get('jwt.accessSecret'),
        signOptions: {
          expiresIn: configService.get('jwt.accessTtl'),
        },
      }),
    }),
    // Phase 4: cross-cutting infrastructure. CommonAuthModule registers the
    // passport-jwt strategy the JwtAuthGuard needs; StorageModule binds the
    // photo StoragePort (local disk in v1, S3-swappable later).
    CommonAuthModule,
    StorageModule,
    // Phase 2: repository-only feature modules — no controllers/services
    // exist in these yet (those land in their own later phases).
    ClientsModule,
    AdminModule,
    NotificationsModule,
    ProvidersModule,
    AuthModule,
    ReservationsModule,
    AvailabilityModule,
    PaymentsModule,
    PayoutsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
