import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Compare-and-delete: only removes the key if it still holds THIS
 * reservation's id. Without this check, a lock that already expired (TTL
 * ran out) and was re-acquired by a different reservation could be deleted
 * out from under that other reservation by a late `release()` call — e.g. a
 * cancel request racing the hold-expiry job for the same slot.
 */
const RELEASE_IF_OWNER_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

/**
 * The ephemeral Redis half of the two-layer no-double-booking defense
 * (docs/uranium.md §10 / docs/roadmap.md §11.2). This absorbs contention
 * during the checkout window cheaply and self-expires; the Postgres
 * `no_overlapping_reservations` EXCLUDE constraint is the correctness
 * guarantee that survives a Redis restart/flush — neither layer alone is
 * sufficient. A dedicated `ioredis` client (not BullMQ's connection) since
 * this only ever issues simple, non-blocking commands.
 */
@Injectable()
export class SlotLockService implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly ttlSeconds: number;

  constructor(config: ConfigService) {
    this.redis = new Redis(config.getOrThrow<string>('redis.url'));
    this.ttlSeconds = config.getOrThrow<number>('hold.ttlSeconds');
  }

  private key(providerId: string, startUtc: Date): string {
    return `slot:${providerId}:${startUtc.toISOString()}`;
  }

  /** `SET key reservationId NX EX ttl` — true iff this reservation won the lock. */
  async acquire(
    providerId: string,
    startUtc: Date,
    reservationId: string,
  ): Promise<boolean> {
    const result = await this.redis.set(
      this.key(providerId, startUtc),
      reservationId,
      'EX',
      this.ttlSeconds,
      'NX',
    );
    return result === 'OK';
  }

  /** No-op if the key is already gone or now held by someone else — release is always safe to call more than once. */
  async release(
    providerId: string,
    startUtc: Date,
    reservationId: string,
  ): Promise<void> {
    await this.redis.eval(
      RELEASE_IF_OWNER_SCRIPT,
      1,
      this.key(providerId, startUtc),
      reservationId,
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
