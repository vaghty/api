import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource, ObjectLiteral } from 'typeorm';
import {
  OWNERSHIP_METADATA,
  OwnershipMeta,
} from '../decorators/check-ownership.decorator';
import { DomainException } from '../exceptions/domain.exception';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * Request shape after JwtAuthGuard + OwnershipGuard have run: `user` is the
 * verified payload, and on success we stash the loaded row as `ownedResource`
 * so the handler/service can use it without a second query.
 */
interface OwnedRequest {
  user?: JwtPayload;
  params?: Record<string, string>;
  ownedResource?: ObjectLiteral;
}

/**
 * Generic "you may only act on your own resource" enforcement, configured per
 * route by @CheckOwnership metadata. This guard is the ONE sanctioned
 * exception to "only repositories touch TypeORM" (§C.6): it must load an
 * arbitrary entity by id to compare its owner column, so keeping it generic
 * (via DataSource) is worth more than routing every entity through its
 * repository. Runs AFTER JwtAuthGuard, so request.user is always present here.
 */
@Injectable()
export class OwnershipGuard implements CanActivate {
  private readonly logger = new Logger(OwnershipGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.getAllAndOverride<OwnershipMeta | undefined>(
      OWNERSHIP_METADATA,
      [context.getHandler(), context.getClass()],
    );
    // Opt-in: a route without @CheckOwnership is not ownership-guarded.
    if (!meta) {
      return true;
    }

    const request = context.switchToHttp().getRequest<OwnedRequest>();
    const user = request.user;
    if (!user) {
      // Misconfiguration: OwnershipGuard placed without JwtAuthGuard ahead of
      // it. Fail closed rather than treat an anonymous caller as an owner.
      this.logger.error(
        'OwnershipGuard ran without an authenticated user — is JwtAuthGuard applied first?',
      );
      throw new DomainException('FORBIDDEN_NOT_OWNER');
    }

    const paramName = meta.param ?? 'id';
    const resourceId = request.params?.[paramName];
    if (!resourceId) {
      throw new DomainException('NOT_FOUND');
    }

    // The one place this guard touches TypeORM — load the row by its UUID PK.
    const row = await this.dataSource
      .getRepository(meta.entity)
      .findOne({ where: { id: resourceId } });
    if (!row) {
      throw new DomainException('NOT_FOUND');
    }

    // Admins are trusted operators — they oversee every reservation/dispute,
    // so they bypass ownership. Still attach the row for handler convenience.
    if (user.role === 'admin') {
      request.ownedResource = row;
      return true;
    }

    const ownerField = meta.ownerFields[user.role];
    if (!ownerField) {
      // This role can never own this resource (e.g. a provider hitting a
      // client-only resource) — not merely a wrong id.
      throw new DomainException('FORBIDDEN_NOT_OWNER');
    }

    if ((row as ObjectLiteral)[ownerField] !== user.sub) {
      throw new DomainException('FORBIDDEN_NOT_OWNER');
    }

    request.ownedResource = row;
    return true;
  }
}
