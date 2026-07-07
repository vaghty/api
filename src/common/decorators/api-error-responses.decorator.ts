import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { ErrorCode, ErrorCodes } from '../exceptions/error-codes';

/**
 * Swagger has no native concept of "this endpoint can also fail like this."
 * Controllers declare their failure modes with catalog codes and this groups
 * them by HTTP status, emitting one @ApiResponse per status so /api/docs
 * always lists every code a client might see for that route — compile-time
 * checked against ErrorCode, so a typo'd code fails the build.
 */
export function ApiErrorResponses(...codes: ErrorCode[]) {
  const byStatus = new Map<number, ErrorCode[]>();
  for (const code of codes) {
    const status = ErrorCodes[code].status;
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }

  const decorators = Array.from(byStatus.entries()).map(
    ([status, codesForStatus]) =>
      ApiResponse({
        status,
        description: `Possible codes: ${codesForStatus.join(', ')}`,
        schema: {
          properties: {
            error: {
              properties: {
                code: { type: 'string', enum: codesForStatus },
                message: { type: 'string' },
                details: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      }),
  );

  return applyDecorators(...decorators);
}
