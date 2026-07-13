import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { I18nService } from 'nestjs-i18n';
import { QUEUES } from '../queue.constants';
import { NotificationRepository } from '../../notifications/repositories/notification.repository';
import { Notification } from '../../notifications/entities/notification.entity';
import {
  renderSms,
  SmsTemplateParams,
} from '../../notifications/sms-templates';
import { ClientRepository } from '../../clients/repositories/client.repository';
import { ProviderRepository } from '../../providers/repositories/provider.repository';
import { AdminRepository } from '../../admin/repositories/admin.repository';
import {
  SMS_PROVIDER,
  SmsProvider,
} from '../../../common/interfaces/sms-provider.interface';
import {
  AuthSubjectType,
  Language,
  NotificationStatus,
} from '../../../common/enums';

interface SmsJobData {
  notificationId: string;
}

interface Recipient {
  phone: string;
  lang: Language;
}

/**
 * Sends one already-persisted Notification row. Rendering happens HERE, at
 * send time — not when the row was created — so a recipient who switches
 * `preferredLang` between enqueue and send gets the new language even for an
 * already-queued message (docs/roadmap.md §13.2).
 *
 * Renders via sms-templates.ts's `renderSms()`, the compile-time-typed
 * wrapper over `I18nService.translate('sms.' + template, ...)` against the
 * `sms.{en,fa}.json` namespaces (Phase 3). The cast below is the one place
 * type information is deliberately dropped: `notification.payload` is a
 * jsonb column, so by the time this job runs it's plain
 * `Record<string, unknown>` — safe only because `NotificationsService.notify()`
 * is the sole writer of that column and is itself checked against
 * `SmsTemplateParams` at every call site.
 *
 * `SmsProvider.sendTemplate(phone, template, params)` was built expecting
 * `params` to carry whatever the concrete adapter needs — here that's the
 * single fully-rendered string, passed as `{ body }`, which is exactly what
 * Kavenegar's non-OTP "regular send API" wants (§13.3: "the regular send API
 * with the pre-rendered body") — no interface change required.
 */
@Processor(QUEUES.SMS)
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(
    private readonly notificationRepository: NotificationRepository,
    private readonly clientRepository: ClientRepository,
    private readonly providerRepository: ProviderRepository,
    private readonly adminRepository: AdminRepository,
    @Inject(SMS_PROVIDER) private readonly smsProvider: SmsProvider,
    private readonly i18n: I18nService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<SmsJobData>): Promise<void> {
    const notification = await this.notificationRepository.findById(
      job.data.notificationId,
    );
    if (!notification) {
      // A job's jobId is derived FROM a notification row that must already
      // exist (docs/roadmap.md §10.1) — a missing row here means data
      // corruption, not a normal race, so this is a loud failure.
      throw new Error(
        `Notification ${job.data.notificationId} not found — cannot render or send.`,
      );
    }
    if (notification.status === NotificationStatus.SENT) {
      // At-least-once delivery: a retried/duplicate delivery of a job whose
      // send already succeeded is a no-op, not a resend.
      return;
    }

    try {
      const { phone, lang } = await this.resolveRecipient(notification);
      const body = renderSms(
        this.i18n,
        notification.template,
        lang,
        notification.payload as SmsTemplateParams[typeof notification.template],
      );
      await this.smsProvider.sendTemplate(phone, notification.template, {
        body,
      });
      await this.notificationRepository.markSent(notification.id);
    } catch (error) {
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade >= attempts) {
        await this.notificationRepository.markFailed(notification.id);
        this.logger.error(
          `Notification ${notification.id} (template=${notification.template}) failed permanently after ${attempts} attempt(s).`,
          error instanceof Error ? error.stack : String(error),
        );
      }
      // Always rethrow: on a non-final attempt this lets BullMQ's own
      // attempts/backoff schedule the retry; on the final attempt it still
      // records the failure in the queue's own history for observability.
      throw error;
    }
  }

  private async resolveRecipient(
    notification: Notification,
  ): Promise<Recipient> {
    switch (notification.recipientType) {
      case AuthSubjectType.CLIENT: {
        const client = await this.clientRepository.findById(
          notification.recipientId,
        );
        if (!client) {
          throw new Error(
            `Client ${notification.recipientId} not found for notification ${notification.id}`,
          );
        }
        return { phone: client.phone, lang: client.preferredLang };
      }
      case AuthSubjectType.PROVIDER: {
        const provider = await this.providerRepository.findById(
          notification.recipientId,
        );
        if (!provider) {
          throw new Error(
            `Provider ${notification.recipientId} not found for notification ${notification.id}`,
          );
        }
        return { phone: provider.phone, lang: provider.preferredLang };
      }
      case AuthSubjectType.ADMIN: {
        const admin = await this.adminRepository.findById(
          notification.recipientId,
        );
        if (!admin) {
          throw new Error(
            `Admin ${notification.recipientId} not found for notification ${notification.id}`,
          );
        }
        // Admins have no preferredLang column (product spec doesn't
        // route SMS to admins in v1) — fall back to the app default.
        return {
          phone: admin.phone,
          lang: this.config.getOrThrow<Language>('i18n.defaultLang'),
        };
      }
      default: {
        // Exhaustiveness guard: a new AuthSubjectType member must update this
        // switch, not silently fall through to an unresolved recipient.
        const exhaustiveCheck: never = notification.recipientType;
        throw new Error(
          `Unsupported recipientType: ${String(exhaustiveCheck)}`,
        );
      }
    }
  }
}
