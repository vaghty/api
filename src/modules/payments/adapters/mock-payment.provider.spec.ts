import { MockPaymentProvider } from './mock-payment.provider';

function makeProvider(): MockPaymentProvider {
  // No configuration: the mock returns the payer to whatever `callbackUrl` it
  // is handed, exactly as a real gateway does.
  return new MockPaymentProvider();
}

describe('MockPaymentProvider', () => {
  describe('capture', () => {
    it("returns the payer to the caller's callbackUrl in Vandar's query shape", async () => {
      // The mock impersonates Vandar, wire format included: `token` +
      // `payment_status`, returned to the callback_url the caller supplied
      // (docs/vandar.md §4.2). It used to redirect to the API's own
      // /payments/callback/mock with Zarinpal's Authority/Status, which meant
      // the one path the whole team could run locally was the one path
      // production would never take.
      const provider = makeProvider();
      const session = await provider.capture({
        amountRial: 100_000,
        reservationId: 'res-1',
        callbackUrl: 'https://vaghty.com/payment/callback',
        description: 'unused',
      });
      expect(session.reference).toMatch(/^MOCK-/);
      expect(session.redirectUrl).toContain(
        'https://vaghty.com/payment/callback?',
      );
      expect(session.redirectUrl).toContain(
        `token=${encodeURIComponent(session.reference)}`,
      );
      expect(session.redirectUrl).toContain('payment_status=OK');
    });

    it('appends to a callbackUrl that already carries a query string', async () => {
      const provider = makeProvider();
      const session = await provider.capture({
        amountRial: 100_000,
        reservationId: 'res-1',
        callbackUrl: 'https://vaghty.com/payment/callback?ref=abc',
        description: '',
      });
      expect(session.redirectUrl).toContain('?ref=abc&token=');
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
