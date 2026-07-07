import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * Injects the authenticated JwtPayload that JwtStrategy attached to
 * request.user. Only meaningful on routes behind JwtAuthGuard — on an
 * unauthenticated route request.user is undefined. The payload shape is the
 * shared JwtPayload contract, not a decorator-local duplicate.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.user as JwtPayload;
  },
);
