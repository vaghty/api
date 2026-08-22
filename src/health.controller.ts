import { Controller, Get, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { FastifyReply } from 'fastify';
import { ConfigService } from '@nestjs/config';
import {
  QueueHealthIndicator,
  DependencyStatus,
} from './modules/queue/queue-health.indicator';
import { VandarTokenService } from './modules/payments/vandar/vandar-token.service';
import { ReconciliationService } from './modules/reconciliation/reconciliation.service';
import {
  StorageHealthService,
  StorageHealth,
} from './common/storage/storage-health.service';

const CHECK_TIMEOUT_MS = 2_000;

interface GatewayTokenCheck {
  status: DependencyStatus | 'not_applicable';
  /** Hours until the ACCESS token expires; it rotates automatically. */
  accessExpiresInHours: number | null;
  /**
   * The one that actually matters. Once the refresh token dies there is no
   * API recovery — a human must reissue from the Vandar dashboard — so this
   * is what turns readiness red, early enough to act on.
   */
  refreshExpiresAt: string | null;
  rotations: number | null;
}

/**
 * How long since the books last provably agreed with the bank.
 *
 * Degraded rather than down: stale reconciliation means nobody has *checked*
 * recently, which is a reason to page an operator, not a reason to pull the
 * instance out of the load balancer. Refusing traffic would take the
 * platform offline over a cron that did not fire.
 */
interface ReconciliationCheck {
  status: 'up' | 'degraded' | 'unknown';
  lastMatchedDate: string | null;
  ageHours: number | null;
}

interface ReadinessBody {
  status: 'ok' | 'error';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
    queues: Record<string, DependencyStatus | 'paused'>;
    gatewayToken: GatewayTokenCheck;
    reconciliation: ReconciliationCheck;
    /**
     * Object storage. Fatal when the configured driver HAS a remote to
     * check and it is unreachable: this instance cannot accept a photo
     * upload, which is precisely what readiness exists to route around.
     * `not_applicable` under the local-disk driver, and never fatal there.
     */
    storage: StorageHealth;
  };
}

/** Races a promise against a timeout so one hung dependency can never hang the readiness probe. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error('health check timed out')), ms),
    ),
  ]);
}

/**
 * Liveness vs readiness (docs/roadmap.md §G), never throttled (an infra
 * probe hitting this on a tight interval must never itself get 429'd) and
 * never guarded (no JwtAuthGuard — orchestrators have no credentials).
 *
 * GET /health — process is up, nothing else. Used for Docker/k8s liveness:
 * "should this container be restarted?"
 *
 * GET /health/ready — every dependency the app actually needs to serve
 * traffic is reachable. Used for readiness: "should this container receive
 * traffic yet?" Deliberately bypasses DomainException/the { error:{...} }
 * envelope — this is an infra-facing, non-i18n endpoint, and the granular
 * per-dependency body (which check failed) is more useful to an
 * orchestrator than a translated human message would be.
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly queueHealth: QueueHealthIndicator,
    private readonly config: ConfigService,
    private readonly vandarTokens: VandarTokenService,
    private readonly reconciliation: ReconciliationService,
    private readonly storageHealth: StorageHealthService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Liveness — the process is up.' })
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({
    summary:
      'Readiness — Postgres, Redis, and every BullMQ queue are reachable.',
  })
  async ready(
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReadinessBody> {
    const [database, queueResult, gatewayToken, reconciliation, storage] =
      await Promise.all([
        this.checkDatabase(),
        this.queueHealth.check(),
        this.checkGatewayToken(),
        this.checkReconciliation(),
        this.storageHealth.check(),
      ]);

    const allUp =
      database === 'up' &&
      queueResult.redis === 'up' &&
      Object.values(queueResult.queues).every((s) => s === 'up') &&
      gatewayToken.status !== 'down' &&
      storage.status !== 'down';

    if (!allUp) {
      reply.status(503);
    }

    return {
      status: allUp ? 'ok' : 'error',
      checks: {
        database,
        redis: queueResult.redis,
        queues: queueResult.queues,
        gatewayToken,
        reconciliation,
        storage,
      },
    };
  }

  /**
   * Only meaningful under Vandar. Under mock or Zarinpal there is no rotating
   * credential, and reporting it as anything but not_applicable would make a
   * perfectly healthy dev environment look broken.
   */
  private async checkGatewayToken(): Promise<GatewayTokenCheck> {
    if (this.config.getOrThrow<string>('payment.provider') !== 'vandar') {
      return {
        status: 'not_applicable',
        accessExpiresInHours: null,
        refreshExpiresAt: null,
        rotations: null,
      };
    }
    try {
      const freshness = await withTimeout(
        this.vandarTokens.getFreshness(),
        CHECK_TIMEOUT_MS,
      );
      return {
        status: freshness.healthy ? 'up' : 'down',
        accessExpiresInHours: freshness.hoursUntilAccessExpiry,
        refreshExpiresAt:
          freshness.refreshTokenExpiresAt?.toISOString() ?? null,
        rotations: freshness.rotationCount,
      };
    } catch {
      return {
        status: 'down',
        accessExpiresInHours: null,
        refreshExpiresAt: null,
        rotations: null,
      };
    }
  }

  /**
   * Never contributes to `allUp`. A missed reconciliation is an operational
   * alert, not a reason to stop serving bookings — see ReconciliationCheck.
   */
  private async checkReconciliation(): Promise<ReconciliationCheck> {
    try {
      const last = await withTimeout(
        this.reconciliation.lastMatched(),
        CHECK_TIMEOUT_MS,
      );
      if (!last) {
        return { status: 'unknown', lastMatchedDate: null, ageHours: null };
      }
      return {
        // A day and a half: one missed nightly run is a blip, two is a
        // pattern worth waking someone for.
        status: last.ageHours <= 36 ? 'up' : 'degraded',
        lastMatchedDate: last.runDate,
        ageHours: last.ageHours,
      };
    } catch {
      return { status: 'unknown', lastMatchedDate: null, ageHours: null };
    }
  }

  private async checkDatabase(): Promise<DependencyStatus> {
    try {
      await withTimeout(this.dataSource.query('SELECT 1'), CHECK_TIMEOUT_MS);
      return 'up';
    } catch {
      return 'down';
    }
  }
}
