import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SMS_PROVIDER } from '../../common/interfaces/sms-provider.interface';
import { Notification } from './entities/notification.entity';
import { NotificationRepository } from './repositories/notification.repository';
import { NotificationsService } from './notifications.service';
import { MockSmsProvider } from './adapters/mock-sms.provider';

/**
 * Owns the notifications table (the outbound-SMS audit log) and the bound
 * SMS_PROVIDER adapter. Exports both NotificationRepository and SMS_PROVIDER
 * so every other module that needs to log/send a notification (auth,
 * reservations, payouts, admin) depends on this module rather than
 * re-registering the entity or picking an SMS adapter itself.
 *
 * Phase 13 replaces this fixed useClass with a config-driven binding
 * (Kavenegar when SMS_PROVIDER=kavenegar, mock otherwise) — no consumer
 * changes, since everyone depends on the SMS_PROVIDER token, not the class.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Notification])],
  providers: [
    NotificationRepository,
    NotificationsService,
    { provide: SMS_PROVIDER, useClass: MockSmsProvider },
  ],
  exports: [NotificationRepository, NotificationsService, SMS_PROVIDER],
})
export class NotificationsModule {}
