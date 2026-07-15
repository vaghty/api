import { MockPaymentProvider } from './mock-payment.provider';

function makeProvider(): MockPaymentProvider {
  const config = { get: jest.fn().mockReturnValue('http://localhost:3000') };
  return new MockPaymentProvider(config as never);
}

describe('MockPaymentProvider', () => {
  describe('createSession', () => {
    it('mints a unique MOCK-prefixed authority and a redirect URL to the mock callback with Status=OK', async () => {
      const provider = makeProvider();
      const session = await provider.createSession({
        amount: 100_000,
        reservationId: 'res-1',
        callbackUrl: 'unused',
        description: 'unused',
      });
      expect(session.authority).toMatch(/^MOCK-/);
      expect(session.redirectUrl).toContain('/api/v1/payments/callback/mock');
      expect(session.redirectUrl).toContain(`Authority=${encodeURIComponent(session.authority)}`);
      expect(session.redirectUrl).toContain('Status=OK');
    });

    it('two sessions never collide on authority', async () => {
      const provider = makeProvider();
      const a = await provider.createSession({ amount: 1, reservationId: 'r1', callbackUrl: '', description: '' });
      const b = await provider.createSession({ amount: 1, reservationId: 'r2', callbackUrl: '', description: '' });
      expect(a.authority).not.toBe(b.authority);
    });
  });

  describe('verify', () => {
    it('succeeds for an authority this instance issued, with a derived refId', async () => {
      const provider = makeProvider();
      const { authority } = await provider.createSession({
        amount: 1, reservationId: 'r1', callbackUrl: '', description: '',
      });
      const result = await provider.verify({ authority, amount: 1 });
      expect(result).toEqual({ ok: true, refId: `MOCKREF-${authority}` });
    });

    it('fails (non-transient) for an authority never issued — e.g. a forged callback', async () => {
      const provider = makeProvider();
      const result = await provider.verify({ authority: 'MOCK-never-issued', amount: 1 });
      expect(result).toEqual({ ok: false });
    });

    it('__forceTransientFailure makes verify() return a retryable failure', async () => {
      const provider = makeProvider();
      const { authority } = await provider.createSession({
        amount: 1, reservationId: 'r1', callbackUrl: '', description: '',
      });
      provider.__forceTransientFailure(authority);
      const result = await provider.verify({ authority, amount: 1 });
      expect(result).toEqual({ ok: false, transient: true });
    });

    it('__forceHardFailure makes verify() return a non-retryable failure', async () => {
      const provider = makeProvider();
      const { authority } = await provider.createSession({
        amount: 1, reservationId: 'r1', callbackUrl: '', description: '',
      });
      provider.__forceHardFailure(authority);
      const result = await provider.verify({ authority, amount: 1 });
      expect(result).toEqual({ ok: false });
    });

    it('forced-transient takes priority over an issued authority', async () => {
      const provider = makeProvider();
      const { authority } = await provider.createSession({
        amount: 1, reservationId: 'r1', callbackUrl: '', description: '',
      });
      provider.__forceTransientFailure(authority);
      const result = await provider.verify({ authority, amount: 1 });
      expect(result.transient).toBe(true);
    });

    it('__reset clears issued and forced state — a previously-valid authority fails afterward', async () => {
      const provider = makeProvider();
      const { authority } = await provider.createSession({
        amount: 1, reservationId: 'r1', callbackUrl: '', description: '',
      });
      provider.__reset();
      const result = await provider.verify({ authority, amount: 1 });
      expect(result).toEqual({ ok: false });
    });
  });
});
