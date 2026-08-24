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
import { HealthModule } from './health.module';
import { CommonAuthModule } from './common/common-auth.module';
import { StorageModule } from './common/storage/storage.module';
import { ClientsModule } from './modules/clients/clients.module';
import { AdminModule } from './modules/admin/admin.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ProvidersModule } from './modules/providers/providers.module';
import { AuthModule } from './modules/auth/auth.module';
import { ReservationsModule } from './modules/reservations/reservations.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { AvailabilityModule } from './modules/availability/availability.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PayoutsModule } from './modules/payouts/payouts.module';
import { PublicModule } from './modules/public/public.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { QueueModule } from './modules/queue/queue.module';
import { PlatformSettingsModule } from './modules/platform-settings/platform-settings.module';
import { LedgerModule } from './modules/ledger/ledger.module';
import { AttributionModule } from './modules/attribution/attribution.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { CredibilityModule } from './modules/credibility/credibility.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { VerticalsModule } from './modules/verticals/verticals.module';
import { VisibilityModule } from './modules/visibility/visibility.module';
import { LeadsModule } from './modules/leads/leads.module';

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
    // ThrottlerModule is global: it registers the storage/options every
    // ThrottlerGuard subclass consumes. Four independent named tiers:
    //   - 'default': the hourly, tightly-sized OTP cap (OtpThrottlerGuard,
    //     /auth/otp/*).
    //   - 'public': a much looser per-minute scraping floor for the
    //     unauthenticated /public/* routes (PublicThrottlerGuard).
    //   - 'paymentCallback': tighter than 'public' for the gateway's own
    //     redirect target — legitimate volume is one hit per checkout, not
    //     browsing traffic (PaymentCallbackThrottlerGuard).
    //   - 'api': the generous catch-all floor for every authenticated route
    //     with no bespoke tier — reservations, clients, providers, payouts,
    //     admin, token refresh/logout (ApiThrottlerGuard).
    // A ThrottlerGuard instance attempts EVERY configured tier on any route
    // it guards unless that tier is explicitly skipped — limits combine as
    // "all active tiers must pass," so the effective limit on a route is the
    // MINIMUM across every tier it doesn't skip. Every guarded route in this
    // app therefore skips the three tiers that are not its own via
    // @SkipThrottle({ <name>: true, ... }) — see auth.controller.ts,
    // public.controller.ts, payments.controller.ts, and the class-level
    // @SkipThrottle on clients/providers/reservations/payouts/admin
    // controllers.
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            name: 'default',
            ttl: 3_600_000,
            limit: config.get<number>('throttle.otpPerIpPerHour', 20),
          },
          {
            name: 'public',
            ttl: 60_000,
            limit: config.get<number>('throttle.publicPerIpPerMinute', 60),
          },
          {
            name: 'paymentCallback',
            ttl: 60_000,
            limit: config.get<number>(
              'throttle.paymentCallbackPerIpPerMinute',
              30,
            ),
          },
          {
            name: 'api',
            ttl: 60_000,
            limit: config.get<number>('throttle.apiPerIpPerMinute', 120),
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
    // Owns every admin-tunable money rule. Registered ahead of the feature
    // modules because reservations, payments and payouts all read a
    // settings snapshot to price and settle a booking.
    PlatformSettingsModule,
    // The double-entry core. Registered before every module that moves
    // money, and exporting only LedgerService so no one can write a balance
    // without passing its validation, idempotency and overdraft guards.
    LedgerModule,
    // Decides whether a booking owes the first-booking commission.
    AttributionModule,
    // Read-only views over the ledger's two wallet account kinds.
    WalletModule,
    // Behavioural credibility: a no-show history follows a client to every
    // salon, raising their deposit floor everywhere.
    CredibilityModule,
    // Nightly proof that the ledger and the real cash pool agree, plus the
    // admin finance reporting that reads the same numbers.
    ReconciliationModule,
    // Non-GMV revenue lines (revenue doc §5). Built, tested, and shipped
    // dark: with their flags off, entitlements grant everything and credits
    // meter nothing, so importing them changes no existing behaviour.
    SubscriptionsModule,
    VisibilityModule,
    VerticalsModule,
    // Phase 2: repository-only feature modules — no controllers/services
    // exist in these yet (those land in their own later phases).
    ClientsModule,
    AdminModule,
    NotificationsModule,
    ProvidersModule,
    AuthModule,
    ReservationsModule,
    ReviewsModule,
    AvailabilityModule,
    PaymentsModule,
    PayoutsModule,
    // Phase 9: the unauthenticated /public/providers/:username/* surface
    // that powers vaghty.com/:username.
    PublicModule,
    // Inbound leads from the marketing site. The one WRITE endpoint on the
    // unauthenticated surface, and the only thing here that spends money on a
    // stranger's input — see LeadsController. Dark until LEADS_ENABLED.
    LeadsModule,
    CalendarModule,
    // Phase 10: BullMQ queues (hold expiry, SMS, reminders, payment
    // verification, payouts, outcome defaults) — every module above that
    // needs to enqueue a job depends on this via its exported producers.
    QueueModule,
    // Phase 16: liveness/readiness. Imports QueueModule itself (for
    // QueueHealthIndicator), so it's declared after QueueModule for
    // readability even though Nest's DI doesn't require import ordering.
    HealthModule,
  ],
})
export class AppModule {}
