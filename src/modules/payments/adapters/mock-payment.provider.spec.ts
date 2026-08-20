import { MockPaymentProvider } from './mock-payment.provider';

function makeProvider(): MockPaymentProvider {
  const config = { get: jest.fn().mockReturnValue('http://localhost:3000') };
  return new MockPaymentProvider(config as never);
}

describe('MockPaymentProvider', () => {
  describe('capture', () => {
    it('mints a unique MOCK-prefixed reference and a redirect URL to the mock callback with Status=OK', async () => {
      const provider = makeProvider();
      const session = await provider.capture({
        amountRial: 100_000,
        reservationId: 'res-1',
        callbackUrl: 'unused',
        description: 'unused',
      });
      expect(session.reference).toMatch(/^MOCK-/);
      expect(session.redirectUrl).toContain('/api/v1/payments/callback/mock');
      expect(session.redirectUrl).toContain(
        `Authority=${encodeURIComponent(session.reference)}`,
      );
      expect(session.redirectUrl).toContain('Status=OK');
    });

    it('two sessions never collide on reference', async () => {
      const provider = makeProvider();
      const a = await provider.capture({
        amountRial: 1,
        reservationId: 'r1',
        callbackUrl: '',
        description: '',
      });
      const b = await provider.capture({
        amountRial: 1,
        reservationId: 'r2',
        callbackUrl: '',
        description: '',
      });
      expect(a.reference).not.toBe(b.reference);
    });
  });

  describe('verify', () => {
    it('succeeds for a reference this instance issued, with a derived receipt', async () => {
      const provider = makeProvider();
      const { reference } = await provider.capture({
        amountRial: 1,
        reservationId: 'r1',
        callbackUrl: '',
        description: '',
      });
      const result = await provider.verify({ reference, amountRial: 1 });
      expect(result).toEqual({
        status: 'verified',
        receiptRef: `MOCKREF-${reference}`,
        paidAmountRial: 1,
        gatewayWageRial: 0,
      });
    });

    it('fails (non-transient) for a reference never issued — e.g. a forged callback', async () => {
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'MOCK-never-issued',
        amountRial: 1,
      });
      expect(result).toMatchObject({ status: 'failed', transient: false });
    });

    it('__forceTransientFailure makes verify() return a retryable failure', async () => {
      const provider = makeProvider();
      const { reference } = await provider.capture({
        amountRial: 1,
        reservationId: 'r1',
        callbackUrl: '',
        description: '',
      });
      provider.__forceTransientFailure(reference);
      const result = await provider.verify({ reference, amountRial: 1 });
      expect(result).toMatchObject({ status: 'failed', transient: true });
    });

    it('__forceHardFailure makes verify() return a non-retryable failure', async () => {
      const provider = makeProvider();
      const { reference } = await provider.capture({
        amountRial: 1,
        reservationId: 'r1',
        callbackUrl: '',
        description: '',
      });
      provider.__forceHardFailure(reference);
      const result = await provider.verify({ reference, amountRial: 1 });
      expect(result).toMatchObject({ status: 'failed', transient: false });
    });

    it('forced-transient takes priority over an issued reference', async () => {
      const provider = makeProvider();
      const { reference } = await provider.capture({
        amountRial: 1,
        reservationId: 'r1',
        callbackUrl: '',
        description: '',
      });
      provider.__forceTransientFailure(reference);
      const result = await provider.verify({ reference, amountRial: 1 });
      expect(result).toMatchObject({ status: 'failed', transient: true });
    });

    it('__reset clears issued and forced state — a previously-valid reference fails afterward', async () => {
      const provider = makeProvider();
      const { reference } = await provider.capture({
        amountRial: 1,
        reservationId: 'r1',
        callbackUrl: '',
        description: '',
      });
      provider.__reset();
      const result = await provider.verify({ reference, amountRial: 1 });
      expect(result).toMatchObject({ status: 'failed', transient: false });
    });
  });
});
