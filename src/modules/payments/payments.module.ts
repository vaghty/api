import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Payment } from './entities/payment.entity';
import { PaymentRepository } from './repositories/payment.repository';

/**
 * Owns the payments table. Exports PaymentRepository so the reservations
 * flow (confirm/callback/reschedule) and admin oversight can depend on it
 * without re-registering the entity themselves.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Payment])],
  providers: [PaymentRepository],
  exports: [PaymentRepository],
})
export class PaymentsModule {}
