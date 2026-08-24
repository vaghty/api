import { Module, OnModuleInit, forwardRef } from '@nestjs/common';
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
import { LeadsProducer } from './producers/leads.producer';
import { HoldExpiryProcessor } from './processors/hold-expiry.processor';
import { SmsProcessor } from './processors/sms.processor';
import { RemindersProcessor } from './processors/reminders.processor';
import { PaymentVerificationProcessor } from './processors/payment-verification.processor';
import { PayoutsProcessor } from './processors/payouts.processor';
import { VandarTokenProcessor } from './processors/vandar-token.processor';
import { EscrowReleaseProducer } from './producers/escrow-release.producer';
import { EscrowReleaseProcessor } from './processors/escrow-release.processor';
import { ReconciliationProcessor } from './processors/reconciliation.processor';
import { ReconciliationModule } from '../reconciliation/reconciliation.module';
import { CredibilityModule } from '../credibility/credibility.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { VisibilityModule } from '../visibility/visibility.module';
import { LeadsModule } from '../leads/leads.module';
import { OutcomeDefaultProcessor } from './processors/outcome-default.processor';
import { LeadsProcessor } from './processors/leads.processor';
import { QueueHealthIndicator } from './queue-health.indicator';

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
 *
 * Phase 11 made the ReservationsModule edge two-way: ReservationsService
 * needs the queue producers (hold-expiry/reminders/outcome-default/sms) to
 * schedule and cancel jobs, so ReservationsModule now imports this module
 * back. That import is wrapped in forwardRef() (required on both sides of
 * the cycle) — and because forwardRef() only defers WHEN a reference is
 * read, not WHEN its file is loaded, any other import here whose own file
 * transitively imports ReservationsModule now sits on that same cycle and
 * needs forwardRef() too: ClientsModule and ProvidersModule both do
 * (Phase 6/7 already depend on ReservationRepository).
 *
 * Phase 12 makes PaymentsModule two-way as well: PaymentVerificationProcessor
 * needs ReservationsService.confirmPayment (via the ReservationsModule import
 * above) to react to a retried verify() succeeding, and PaymentsService needs
 * PaymentVerificationProducer (exported below) to schedule that retry from
 * the payment callback — so PaymentsModule now imports this module back too,
 * forwardRef() on both sides.
 *
 * Phase 13 makes NotificationsModule two-way as well: NotificationsService.notify()
 * needs SmsProducer (exported below) to enqueue a send after writing the
 * audit row, while SmsProcessor/RemindersProcessor here still need
 * NotificationRepository/SMS_PROVIDER from NotificationsModule — forwardRef()
 * on both sides, same as the two edges above.
 *
 * Phase 14 ends PayoutsModule's run as a confirmed leaf: PayoutsService now
 * depends on ReservationRepository (via a forwardRef'd import of
 * ReservationsModule — see payouts.module.ts), which sits on the same cycle
 * as ClientsModule/ProvidersModule above for the identical reason, so this
 * import is now wrapped in forwardRef() too.
 *
 * Phase 15 ends AdminModule's leaf status: it now imports Providers/
 * Reservations/Payments/Notifications (for the admin panel's approve/
 * suspend/dispute/metrics endpoints — see admin.module.ts), so this edge is
 * now wrapped in forwardRef() too, mirroring every other module on this SCC.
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
      { name: QUEUES.VANDAR_TOKEN },
      { name: QUEUES.RECONCILIATION },
      {
        name: QUEUES.LEADS,
        // Five attempts on a 30s exponential backoff, matching SMS: the same
        // gateway, the same failure modes. A lead that never reaches the
        // operator's phone is a lost conversation, and the submitter has
        // already left the page and cannot be asked to try again.
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
        },
      },
      {
        name: QUEUES.ESCROW_RELEASE,
        // Retry a failed release: the money is genuinely owed, so giving up
        // silently would strand it in escrow indefinitely.
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60_000 },
        },
      },
    ),
    forwardRef(() => ReservationsModule),
    forwardRef(() => NotificationsModule),
    // LeadsProcessor needs LeadRepository. LeadsModule imports this one back
    // for LeadsProducer, so forwardRef() on both sides — the same two-way edge
    // as NotificationsModule directly above.
    forwardRef(() => LeadsModule),
    forwardRef(() => PaymentsModule),
    forwardRef(() => PayoutsModule),
    forwardRef(() => ClientsModule),
    forwardRef(() => ProvidersModule),
    forwardRef(() => AdminModule),
    forwardRef(() => ReconciliationModule),
    // The nightly job also ages credibility strikes, renews subscriptions,
    // and retires spent placements — one cadence, one queue.
    forwardRef(() => CredibilityModule),
    SubscriptionsModule,
    VisibilityModule,
  ],
  providers: [
    HoldExpiryProducer,
    SmsProducer,
    RemindersProducer,
    PaymentVerificationProducer,
    OutcomeDefaultProducer,
    LeadsProducer,
    EscrowReleaseProducer,
    HoldExpiryProcessor,
    SmsProcessor,
    RemindersProcessor,
    PaymentVerificationProcessor,
    PayoutsProcessor,
    OutcomeDefaultProcessor,
    VandarTokenProcessor,
    EscrowReleaseProcessor,
    ReconciliationProcessor,
    LeadsProcessor,
    QueueHealthIndicator,
  ],
  exports: [
    HoldExpiryProducer,
    EscrowReleaseProducer,
    SmsProducer,
    RemindersProducer,
    PaymentVerificationProducer,
    OutcomeDefaultProducer,
    LeadsProducer,
    // Phase 16: HealthModule injects this for GET /health/ready's Redis +
    // per-queue reachability checks (docs/roadmap.md §10's own note names
    // this exact class for that purpose).
    QueueHealthIndicator,
  ],
})
export class QueueModule implements OnModuleInit {
  constructor(
    @InjectQueue(QUEUES.PAYOUTS) private readonly payoutsQueue: Queue,
    @InjectQueue(QUEUES.VANDAR_TOKEN)
    private readonly vandarTokenQueue: Queue,
    @InjectQueue(QUEUES.RECONCILIATION)
    private readonly reconciliationQueue: Queue,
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
    await this.registerVandarTokenRefresh();
    await this.registerReconciliation();
    await this.payoutsQueue.add(
      'run-aggregation',
      {},
      {
        repeat: { pattern: this.config.getOrThrow<string>('payout.cron') },
        jobId: 'payouts:cron',
      },
    );
  }

  /**
   * Schedules the nightly reconciliation.
   *
   * Runs under every gateway, not just Vandar. The external balance check
   * needs a gateway that can answer, but the ledger's own invariant sweep
   * does not — and a bug in our arithmetic is worth catching in staging on
   * the mock adapter, before it reaches production money.
   */
  private async registerReconciliation(): Promise<void> {
    await this.reconciliationQueue.add(
      'nightly',
      {},
      {
        repeat: {
          pattern: this.config.getOrThrow<string>('reconciliation.cron'),
        },
        jobId: 'reconciliation:cron',
      },
    );
  }

  /**
   * Schedules the Vandar token rotation, but only when Vandar is actually the
   * bound gateway — under mock or Zarinpal there is no pair to keep alive and
   * the job would just log noise every six hours.
   *
   * Re-adding the same repeatable definition on each boot is idempotent by
   * BullMQ's design; it does not stack up a second schedule.
   */
  private async registerVandarTokenRefresh(): Promise<void> {
    if (this.config.getOrThrow<string>('payment.provider') !== 'vandar') {
      return;
    }
    await this.vandarTokenQueue.add(
      'refresh-if-due',
      {},
      {
        repeat: {
          pattern: this.config.getOrThrow<string>(
            'payment.vandar.tokenRefreshCron',
          ),
        },
        jobId: 'vandar-token:cron',
      },
    );
  }
}
