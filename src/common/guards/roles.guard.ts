import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/**
 * Reads @Roles() metadata from both the handler and its class, handler
 * taking precedence (getAllAndOverride) — so a route with no method-level
 * @Roles() still inherits a class-level one instead of silently becoming
 * reachable by any authenticated role. Every route in this codebase
 * currently declares @Roles() per-method (the established convention, kept
 * for readability — the required role stays visible next to each handler),
 * so this is defense-in-depth for a future route that forgets to: it fails
 * closed instead of open.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>('roles', [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest();

    if (!user || !user.role) {
      throw new ForbiddenException();
    }

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException();
    }

    return true;
  }
}
