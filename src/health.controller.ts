import { Controller, Get, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { FastifyReply } from 'fastify';
import {
  QueueHealthIndicator,
  DependencyStatus,
} from './modules/queue/queue-health.indicator';

const CHECK_TIMEOUT_MS = 2_000;

interface ReadinessBody {
  status: 'ok' | 'error';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
    queues: Record<string, DependencyStatus | 'paused'>;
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
    const [database, queueResult] = await Promise.all([
      this.checkDatabase(),
      this.queueHealth.check(),
    ]);

    const allUp =
      database === 'up' &&
      queueResult.redis === 'up' &&
      Object.values(queueResult.queues).every((s) => s === 'up');

    if (!allUp) {
      reply.status(503);
    }

    return {
      status: allUp ? 'ok' : 'error',
      checks: {
        database,
        redis: queueResult.redis,
        queues: queueResult.queues,
      },
    };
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
