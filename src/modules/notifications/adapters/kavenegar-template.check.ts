import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const REQUEST_TIMEOUT_MS = 10_000;

/** Safety bound on the templatelist page walk, in case metadata is ever absent or malformed. */
const MAX_TEMPLATE_PAGES = 10;

interface KavenegarEnvelope<T> {
  return?: { status?: number; message?: string };
  metadata?: { totalpages?: string };
  entries?: T;
}

/** Only the fields we read. Kavenegar returns considerably more per template. */
interface TemplateEntry {
  name?: string;
  title?: string;
  status?: string;
}

/**
 * Startup check that the Verify/Lookup template named by KAVENEGAR_OTP_TEMPLATE
 * actually exists on the Kavenegar account, warning loudly when it doesn't.
 * OTP login is the only way into the product, and a missing or unapproved
 * template fails every send with status 424 — this turns that from a runtime
 * mystery into one obvious line in the boot log.
 *
 * Check-only by design: it does NOT create the template. Kavenegar's
 * verify/addtemplate rejects programmatic creation on this account (status 402,
 * "عملیات ناموفق بود", reproduced with plain curl outside this codebase), and
 * templates require manual review before they can send anyway — so templates
 * are created by hand in the Kavenegar panel. See docs/runbook.md §6.1 for the
 * exact template text to register.
 *
 * Uses plain `fetch` rather than the `kavenegar` SDK because the SDK exposes no
 * template methods at all (only Send/VerifyLookup/AccountInfo/… — see
 * node_modules/kavenegar/kavenegar.js) and its generic `request()` is typed to
 * a closed union of method names that excludes templatelist.
 *
 * Runs only when SMS_PROVIDER=kavenegar AND an API key is present — under the
 * default mock provider it is a no-op and makes zero network calls, so tests
 * and local dev are untouched.
 *
 * NOTHING here is allowed to fail boot. A Kavenegar outage, an expired key, or
 * a changed response shape degrades to a logged error: the API still starts and
 * OTP sends fail loudly at send time (where they are already handled) rather
 * than taking the whole service down at startup.
 */
@Injectable()
export class KavenegarTemplateCheck implements OnModuleInit {
  private readonly logger = new Logger(KavenegarTemplateCheck.name);

  constructor(private readonly config: ConfigService) {}

  async onModuleInit(): Promise<void> {
    if (this.config.get<string>('sms.provider') !== 'kavenegar') {
      return;
    }

    const apiKey = this.config.get<string>('sms.kavenegarApiKey');
    if (!apiKey) {
      this.logger.warn(
        'SMS_PROVIDER=kavenegar but KAVENEGAR_API_KEY is empty — skipping OTP template check.',
      );
      return;
    }

    const template = this.config.getOrThrow<string>('sms.kavenegarOtpTemplate');

    try {
      const existing = await this.findTemplate(apiKey, template);

      if (!existing) {
        this.logger.warn(
          `OTP template "${template}" does not exist on this Kavenegar account. ` +
            'Create it manually in the Kavenegar panel (docs/runbook.md §6.1) — ' +
            'until then every OTP send fails with status 424 and nobody can log in.',
        );
        return;
      }

      // Kavenegar reviews templates manually; an existing-but-unapproved one
      // still cannot send, so it deserves the same loud warning as a missing one.
      const status = existing.status;
      if (typeof status === 'string' && !/^approved$/i.test(status)) {
        this.logger.warn(
          `OTP template "${template}" exists but its Kavenegar status is "${status}" — ` +
            'OTP sends will fail until Kavenegar approves it.',
        );
        return;
      }

      this.logger.log(
        `OTP template "${template}" is registered on the account.`,
      );
    } catch (error) {
      this.logger.error(
        `Could not check the Kavenegar OTP template "${template}": ${
          error instanceof Error ? error.message : String(error)
        }. Startup continues; OTP sends will surface the failure instead.`,
      );
    }
  }

  /** Pages through templatelist looking for an exact name match. Kavenegar matches template names case-insensitively, so this does too. */
  private async findTemplate(
    apiKey: string,
    name: string,
  ): Promise<TemplateEntry | undefined> {
    const target = name.toLowerCase();
    let lastPage = MAX_TEMPLATE_PAGES;

    for (let page = 1; page <= Math.min(lastPage, MAX_TEMPLATE_PAGES); page++) {
      const body = await this.call<TemplateEntry[]>(apiKey, 'templatelist', {
        page: String(page),
      });

      const totalPages = Number(body.metadata?.totalpages);
      if (Number.isFinite(totalPages) && totalPages > 0) {
        lastPage = totalPages;
      }

      const entries = body.entries;
      // Empty page (or a non-array, if the shape ever changes) means we've run
      // off the end of the list — treat as "not found" rather than looping.
      if (!Array.isArray(entries) || entries.length === 0) {
        return undefined;
      }

      const match = entries.find(
        (entry) => (entry.name ?? entry.title)?.toLowerCase() === target,
      );
      if (match) {
        return match;
      }
    }

    return undefined;
  }

  /**
   * One form-encoded POST to the verify scope, returning the whole envelope
   * (callers need `metadata` as well as `entries`) and treating any
   * return.status other than 200 as an error.
   *
   * The API key travels in the URL path, so no error raised here may include
   * the URL — an exception message ends up in logs, and the key is a
   * credential. Only the method name and Kavenegar's own status/message are
   * ever surfaced.
   */
  private async call<T>(
    apiKey: string,
    method: string,
    params: Record<string, string>,
  ): Promise<KavenegarEnvelope<T>> {
    const response = await fetch(
      `https://api.kavenegar.com/v1/${apiKey}/verify/${method}.json`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    // Kavenegar mirrors its business status into the HTTP status, so a non-2xx
    // still carries a readable JSON envelope — parse before judging.
    const body = (await response.json()) as KavenegarEnvelope<T>;
    const status = body.return?.status;

    if (status !== 200) {
      throw new Error(
        `verify/${method} returned status=${String(status ?? response.status)} message=${
          body.return?.message ?? 'unknown'
        }`,
      );
    }

    return body;
  }
}
