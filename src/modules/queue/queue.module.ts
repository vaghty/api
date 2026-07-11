import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES } from './queue.constants';
import { ReservationsModule } from '../reservations/reservations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { PayoutsModule } from '../payouts/payouts.module';
import { ClientsModule } from '../clients/clients.module';
import { ProvidersModule } from '../providers/providers.module';
import { AdminModule } from '../admin/admin.module';
import { HoldExpiryProducer } from './producers/hold-expiry.producer';
import { SmsProducer } from './producers/sms.producer';
import { RemindersProducer } from './producers/reminders.producer';
import { PaymentVerificationProducer } from './producers/payment-verification.producer';
import { OutcomeDefaultProducer } from './producers/outcome-default.producer';
import { HoldExpiryProcessor } from './processors/hold-expiry.processor';
import { SmsProcessor } from './processors/sms.processor';
import { RemindersProcessor } from './processors/reminders.processor';
import { PaymentVerificationProcessor } from './processors/payment-verification.processor';
import { PayoutsProcessor } from './processors/payouts.processor';
import { OutcomeDefaultProcessor } from './processors/outcome-default.processor';

/**
 * Everything slow, delayed, or repeated runs through BullMQ on Redis
 * (docs/roadmap.md §10 / docs/tech.md §6). This module registers all six
 * queues, provides the five typed producer services other modules depend on
 * (never raw BullMQ — see the exports below), and hosts the six idempotent
 * processors.
 *
 * Imports reach across to every module whose repositories the processors
 * need (docs/roadmap.md §C.6: cross-module access only through the owning
 * module's own exports, never by re-registering someone else's entity).
 * None of these imported modules import QueueModule back, so this is a
 * one-directional edge in the module graph, not a cycle.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        // Plain connection options (not a pre-built ioredis instance) so
        // BullMQ configures its own connections' internal retry/blocking
        // behavior correctly — the common "maxRetriesPerRequest must be
        // null" pitfall only applies when handing BullMQ an already-built
        // client yourself.
        const url = new URL(config.getOrThrow<string>('redis.url'));
        return {
          connection: {
            host: url.hostname,
            port: Number(url.port) || 6379,
            password: url.password || undefined,
            db:
              url.pathname && url.pathname !== '/'
                ? Number(url.pathname.slice(1))
                : undefined,
          },
        };
      },
    }),
    BullModule.registerQueue(
      { name: QUEUES.HOLD_EXPIRY },
      {
        name: QUEUES.SMS,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
        },
      },
      { name: QUEUES.REMINDERS },
      {
        name: QUEUES.PAYMENT_VERIFICATION,
        defaultJobOptions: {
          attempts: 6,
          backoff: { type: 'exponential', delay: 60_000 },
        },
      },
      { name: QUEUES.PAYOUTS },
      { name: QUEUES.OUTCOME_DEFAULT },
    ),
    ReservationsModule,
    NotificationsModule,
    PaymentsModule,
    PayoutsModule,
    ClientsModule,
    ProvidersModule,
    AdminModule,
  ],
  providers: [
    HoldExpiryProducer,
    SmsProducer,
    RemindersProducer,
    PaymentVerificationProducer,
    OutcomeDefaultProducer,
    HoldExpiryProcessor,
    SmsProcessor,
    RemindersProcessor,
    PaymentVerificationProcessor,
    PayoutsProcessor,
    OutcomeDefaultProcessor,
  ],
  exports: [
    HoldExpiryProducer,
    SmsProducer,
    RemindersProducer,
    PaymentVerificationProducer,
    OutcomeDefaultProducer,
  ],
})
export class QueueModule implements OnModuleInit {
  constructor(
    @InjectQueue(QUEUES.PAYOUTS) private readonly payoutsQueue: Queue,
    private readonly config: ConfigService,
  ) {}

  /**
   * Registers the payout aggregation's repeatable schedule once at boot.
   * Re-adding the same repeatable definition (name + pattern) on every
   * restart is idempotent by BullMQ's own design — it does not create a
   * second schedule. No data payload is attached: the processor computes
   * its own period boundary from "now" at fire time (see
   * payout-period.util.ts) rather than trusting a static payload that could
   * never adapt to firing on the 1st versus the 15th.
   */
  async onModuleInit(): Promise<void> {
    await this.payoutsQueue.add(
      'run-aggregation',
      {},
      {
        repeat: { pattern: this.config.getOrThrow<string>('payout.cron') },
        jobId: 'payouts:cron',
      },
    );
  }
}
