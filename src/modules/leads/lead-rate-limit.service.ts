import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Daily per-IP and per-phone caps on lead submissions.
 *
 * ── WHY THIS IS NOT A THROTTLER TIER ──────────────────────────────────────
 *
 * app.module.ts spells out the trap: a ThrottlerGuard attempts EVERY
 * configured named tier on any route it guards unless that tier is explicitly
 * skipped, so a route's effective limit is the minimum across all tiers it does
 * not skip. Adding a fifth tier sized for a marketing form would therefore
 * apply that tiny limit to reservations, payments and auth as well — unless
 * every existing controller's @SkipThrottle were edited to name it. That is a
 * large, silent blast radius for one endpoint.
 *
 * Doing it here instead has zero blast radius, and buys something a
 * transport-level throttler cannot do at all: keying on the NORMALISED PHONE.
 * The abuse worth stopping is not "many requests from one address" — this
 * endpoint spends real money on SMS, so it is "the same number submitted over
 * and over", which survives an IP change and is invisible to @nestjs/throttler.
 *
 * The controller still carries PublicThrottlerGuard for the ordinary
 * per-minute flood floor. These caps sit on top of it, not instead of it.
 *
 * A dedicated ioredis client, not BullMQ's connection — the same choice, for
 * the same reason, as SlotLockService: simple non-blocking commands only.
 */
@Injectable()
export class LeadRateLimitService implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(private readonly config: ConfigService) {
    this.redis = new Redis(config.getOrThrow<string>('redis.url'));
  }

  /**
   * Counts this attempt and reports whether it is still within budget.
   *
   * INCR-then-compare, not compare-then-INCR: the first form is atomic, the
   * second is a race two concurrent submissions win together. The EXPIRE is
   * applied only when the counter is created — reapplying it on every hit would
   * let a steady trickle of requests hold the window open forever, so a
   * submitter who keeps trying past the cap could never age out of it.
   *
   * A `false` here means "over budget"; the caller decides what to do about it.
   */
  private async hit(key: string, limit: number): Promise<boolean> {
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 24 * 60 * 60);
    return count <= limit;
  }

  /** UTC day. The window is a rolling 24h from first hit anyway (see hit()); this only namespaces the key. */
  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  async allowIp(ipHash: string): Promise<boolean> {
    return this.hit(
      `leads:ip:${ipHash}:${this.today()}`,
      this.config.getOrThrow<number>('leads.maxPerIpPerDay'),
    );
  }

  async allowPhone(phoneE164: string): Promise<boolean> {
    return this.hit(
      `leads:phone:${phoneE164}:${this.today()}`,
      this.config.getOrThrow<number>('leads.maxPerPhonePerDay'),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
