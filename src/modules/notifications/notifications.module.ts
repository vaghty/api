import { Module, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SMS_PROVIDER } from '../../common/interfaces/sms-provider.interface';
import { Notification } from './entities/notification.entity';
import { NotificationRepository } from './repositories/notification.repository';
import { NotificationsService } from './notifications.service';
import { MockSmsProvider } from './adapters/mock-sms.provider';
import { KavenegarSmsProvider } from './adapters/kavenegar.provider';
import { KavenegarTemplateCheck } from './adapters/kavenegar-template.check';
import { QueueModule } from '../queue/queue.module';
import { NotificationsController } from './notifications.controller';

/**
 * Owns the notifications table (the outbound-SMS audit log) and the bound
 * SMS_PROVIDER adapter. Exports NotificationRepository, NotificationsService,
 * and SMS_PROVIDER so every other module that needs to send/log a
 * notification (auth, reservations, payouts, admin) depends on this module
 * rather than re-registering the entity or picking an SMS adapter itself.
 *
 * SMS_PROVIDER is config-driven, mirroring PaymentsModule's PAYMENT_PROVIDER
 * factory exactly: both MockSmsProvider and KavenegarSmsProvider are
 * registered as plain providers (Nest instantiates both regardless of which
 * is selected — see KavenegarSmsProvider's own header comment on why its
 * constructor stays lazy/config-free), and the factory below binds whichever
 * SMS_PROVIDER names.
 *
 * NotificationsService.notify() needs SmsProducer (QueueModule) to enqueue a
 * send after writing the audit row. QueueModule already imports this module
 * (SmsProcessor/RemindersProcessor need NotificationRepository/SMS_PROVIDER),
 * so this is now a genuine two-way edge — resolved with forwardRef() on both
 * sides, the same pattern already used for ReservationsModule/PaymentsModule
 * <-> QueueModule (see queue.module.ts's own header comment).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Notification]),
    forwardRef(() => QueueModule),
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationRepository,
    NotificationsService,
    MockSmsProvider,
    KavenegarSmsProvider,
    // Read-only boot check that the Verify/Lookup OTP template exists on the
    // account (it is created by hand in the Kavenegar panel). Self-gating on
    // SMS_PROVIDER (no-op under mock), so it is registered unconditionally
    // alongside the two adapters rather than being wired into the factory.
    KavenegarTemplateCheck,
    {
      provide: SMS_PROVIDER,
      useFactory: (
        config: ConfigService,
        mock: MockSmsProvider,
        kavenegar: KavenegarSmsProvider,
      ) => (config.get('sms.provider') === 'kavenegar' ? kavenegar : mock),
      inject: [ConfigService, MockSmsProvider, KavenegarSmsProvider],
    },
  ],
  exports: [NotificationRepository, NotificationsService, SMS_PROVIDER],
})
export class NotificationsModule {}
