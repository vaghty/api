import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { I18nService } from 'nestjs-i18n';
import { QUEUES } from '../queue.constants';
import { LeadRepository } from '../../leads/repositories/lead.repository';
import { Lead } from '../../leads/entities/lead.entity';
import {
  SMS_PROVIDER,
  SmsProvider,
} from '../../../common/interfaces/sms-provider.interface';
import {
  Language,
  LeadTopic,
  NotificationStatus,
} from '../../../common/enums';

interface LeadJobData {
  leadId: string;
}

/**
 * How much of a lead's free-text message goes into the SMS.
 *
 * Persian is UCS-2 on the wire, so a segment is 70 characters — not the 160 a
 * GSM-7 message gets. The DTO allows 500, which would be seven segments and
 * seven times the cost, for a message the operator is going to read in full in
 * the dashboard anyway. The row is the record; this is the notification.
 */
const MESSAGE_PREVIEW_CHARS = 120;

/**
 * Sends one inbound lead to the platform operator's phone.
 *
 * The recipient is a config value, not a user — which is the whole reason
 * leads do not travel on the SMS queue (see QUEUES.LEADS). Rendering happens
 * here at send time, in the platform's default language: the reader is the
 * operator, always the same person, so there is no per-recipient language to
 * resolve.
 *
 * This processor is the single retry owner. KavenegarSmsProvider never retries
 * internally, and that rule does not bend for this path.
 */
@Processor(QUEUES.LEADS)
export class LeadsProcessor extends WorkerHost {
  private readonly logger = new Logger(LeadsProcessor.name);

  constructor(
    private readonly leads: LeadRepository,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly i18n: I18nService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<LeadJobData>): Promise<void> {
    const lead = await this.leads.findById(job.data.leadId);
    if (!lead) {
      // The jobId is derived FROM a row that must already exist, so a missing
      // one is corruption, not a race. Loud, same as SmsProcessor.
      throw new Error(`Lead ${job.data.leadId} not found — cannot notify.`);
    }
    if (lead.smsStatus === NotificationStatus.SENT) {
      // At-least-once delivery: a duplicate job for an already-sent lead is a
      // no-op, not a second SMS to the operator at 3am.
      return;
    }

    try {
      await this.sms.sendTemplate(
        this.config.getOrThrow<string>('leads.notifyPhone'),
        'lead_received',
        { body: this.render(lead) },
      );
      await this.leads.markSent(lead.id);
    } catch (error) {
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade >= attempts) {
        await this.leads.markFailed(lead.id);
        // Deliberately loud and deliberately without the lead's phone number:
        // the id is enough to find the row, which has everything.
        this.logger.error(
          `Lead ${lead.id} notification failed permanently after ${attempts} attempt(s). ` +
            `The lead itself is safe in the leads table — replay it rather than asking the submitter again.`,
          error instanceof Error ? error.stack : String(error),
        );
      }
      // Always rethrow: a non-final attempt lets BullMQ schedule the retry, a
      // final one still records the failure in the queue's history.
      throw error;
    }
  }

  private render(lead: Lead): string {
    const lang = this.config.getOrThrow<Language>('i18n.defaultLang');
    // Untyped `translate` like renderSms does — the generic overload resolves
    // to `unknown` here, and the leads namespace has no template-params type to
    // key it off the way sms-templates.ts does for NotificationTemplate.
    const t = (key: string, args?: Record<string, unknown>): string =>
      this.i18n.translate(`leads.${key}`, { lang, args });

    const TOPIC_KEY: Record<LeadTopic, string> = {
      [LeadTopic.INVESTMENT]: 'topic_investment',
      [LeadTopic.PARTNERSHIP]: 'topic_partnership',
      [LeadTopic.OTHER]: 'topic_other',
    };

    const message = lead.message
      ? lead.message.length > MESSAGE_PREVIEW_CHARS
        ? `${lead.message.slice(0, MESSAGE_PREVIEW_CHARS)}…`
        : lead.message
      : t('no_message');

    return t('lead_received', {
      name: lead.name,
      // Local 09… form: this is read by a human who is about to tap it to call
      // back, and +98 is not what an Iranian phone dials.
      phone: lead.phone.replace(/^\+98/, '0'),
      topic: t(TOPIC_KEY[lead.topic]),
      message,
    });
  }
}
