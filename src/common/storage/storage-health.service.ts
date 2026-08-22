import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { STORAGE_PORT, StoragePort } from '../interfaces/storage.port';

export type StorageHealth = {
  driver: string;
  status: 'up' | 'down' | 'not_applicable';
};

/**
 * Boot-time probe and readiness check for the configured storage backend
 * (D3-T08).
 *
 * TWO CALLERS, TWO DIFFERENT DECISIONS, ON PURPOSE.
 *
 * At boot this LOGS LOUDLY AND DOES NOT THROW. A wrong *driver* already
 * refuses to start — that is StorageModule's explicit driver map, and it is
 * the right call because a misconfiguration never fixes itself. But an
 * unreachable bucket is usually MinIO still coming up in the same
 * docker-compose, and killing the API for it turns a five-second startup race
 * into a crash loop that looks like a code bug.
 *
 * Readiness, by contrast, is exactly the place to be strict: while storage is
 * unreachable this instance genuinely cannot serve a photo upload, and a
 * readiness probe's whole job is to keep traffic away from an instance that
 * cannot do its work. So the same failure logs at boot and gates traffic
 * afterwards, which is the combination that gets an operator both the early
 * warning and the safe behaviour.
 */
@Injectable()
export class StorageHealthService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StorageHealthService.name);

  constructor(
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const health = await this.check();
    if (health.status === 'down') {
      this.logger.error(
        `Storage driver "${health.driver}" is NOT reachable. Photo uploads will fail ` +
          'and /health/ready will report not-ready until it recovers. Check the ' +
          'endpoint, the credentials, and that both buckets exist (yarn minio:check).',
      );
      return;
    }
    if (health.status === 'up') {
      this.logger.log(`Storage driver "${health.driver}" reachable.`);
    }
  }

  async check(): Promise<StorageHealth> {
    const driver = this.config.getOrThrow<string>('storage.driver');
    if (!this.storage.checkHealth) {
      // Local disk: no remote to be unreachable. Reporting it as `up` would
      // imply a check ran; `not_applicable` says honestly that none did.
      return { driver, status: 'not_applicable' };
    }
    try {
      await this.storage.checkHealth();
      return { driver, status: 'up' };
    } catch (err) {
      this.logger.warn(`Storage health check failed: ${String(err)}`);
      return { driver, status: 'down' };
    }
  }
}
