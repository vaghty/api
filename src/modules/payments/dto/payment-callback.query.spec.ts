import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  PaymentCallbackQueryDto,
  callbackReference,
  callbackStatus,
} from './payment-callback.query';

function parse(query: Record<string, string>): PaymentCallbackQueryDto {
  return plainToInstance(PaymentCallbackQueryDto, query);
}

/**
 * The gateway's redirect target.
 *
 * This DTO used to require Zarinpal's `Authority` + `Status`, which meant a
 * real Vandar callback — `?token=…&payment_status=OK` (docs/vandar.md §4.2) —
 * failed validation with a 400. A 400 here is the worst failure this flow has:
 * the payer's money has already moved and they are shown an error instead of
 * their booking.
 */
describe('payment callback query', () => {
  describe('validation', () => {
    it("accepts Vandar's shape", async () => {
      const dto = parse({ token: 'abc123', payment_status: 'OK' });
      await expect(validate(dto)).resolves.toEqual([]);
    });

    it("accepts Zarinpal's shape", async () => {
      const dto = parse({ Authority: 'A0000001', Status: 'OK' });
      await expect(validate(dto)).resolves.toEqual([]);
    });

    it('accepts a callback carrying neither, rather than throwing', async () => {
      // Resolves to "unknown reference" downstream, which redirects to the
      // failure page. A redirect target must always end in a redirect.
      const dto = parse({});
      await expect(validate(dto)).resolves.toEqual([]);
    });

    it('rejects a status value no gateway sends', async () => {
      const dto = parse({ token: 'abc', payment_status: 'MAYBE' });
      await expect(validate(dto)).resolves.not.toEqual([]);
    });

    it('rejects an over-long reference', async () => {
      // Untrusted input that reaches a WHERE clause and the logs.
      const dto = parse({ token: 'x'.repeat(256) });
      await expect(validate(dto)).resolves.not.toEqual([]);
    });
  });

  describe('callbackReference', () => {
    it("reads Vandar's token", () => {
      expect(callbackReference(parse({ token: 'abc' }))).toBe('abc');
    });

    it("reads Zarinpal's Authority", () => {
      expect(callbackReference(parse({ Authority: 'A1' }))).toBe('A1');
    });

    it('prefers token when both are somehow present', () => {
      expect(callbackReference(parse({ token: 'v', Authority: 'z' }))).toBe('v');
    });

    it('is empty when neither is present', () => {
      expect(callbackReference(parse({}))).toBe('');
    });
  });

  describe('callbackStatus', () => {
    it('reads each gateway’s spelling', () => {
      expect(callbackStatus(parse({ payment_status: 'FAILED' }))).toBe('FAILED');
      expect(callbackStatus(parse({ Status: 'NOK' }))).toBe('NOK');
    });

    it('treats a missing status as OK so the gateway is asked directly', () => {
      // The safe default in both directions: verifying a payment that was
      // never made returns a failure and costs one API call, whereas skipping
      // verification on a payment that WAS made loses the money.
      expect(callbackStatus(parse({ token: 'abc' }))).toBe('OK');
    });
  });
});
