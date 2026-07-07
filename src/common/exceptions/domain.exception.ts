import { HttpException } from '@nestjs/common';
import { ErrorCode, ErrorCodes } from './error-codes';

/**
 * The only exception business code throws for expected failures. Carries a
 * stable §E code (what frontends switch on) and optional i18n interpolation
 * args (e.g. { minutes: 180 }). Message text lives only in
 * i18n/{lang}/errors.json — throwing code never contains inline English or
 * Farsi. code/args are public readonly fields (not just inside
 * getResponse()) so AllExceptionsFilter can read them with no casting.
 */
export class DomainException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    public readonly args?: Record<string, string | number>,
  ) {
    super({ code, args }, ErrorCodes[code].status);
  }
}
