import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Notification } from './entities/notification.entity';
import { NotificationRepository } from './repositories/notification.repository';

/**
 * Owns the notifications table (the outbound-SMS audit log). Exports
 * NotificationRepository so every other module that needs to log/send a
 * notification (auth, reservations, payouts, admin) depends on this module
 * rather than re-registering the entity itself.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Notification])],
  providers: [NotificationRepository],
  exports: [NotificationRepository],
})
export class NotificationsModule {}
