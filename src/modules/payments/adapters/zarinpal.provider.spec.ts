import { ZarinpalPaymentProvider } from './zarinpal.provider';

const CONFIG_VALUES: Record<string, unknown> = {
  'payment.zarinpalSandbox': true,
  'payment.zarinpalMerchantId': 'merchant-123',
  'currency.unit': 'IRR',
};

function makeProvider(
  overrides: Record<string, unknown> = {},
): ZarinpalPaymentProvider {
  const values = { ...CONFIG_VALUES, ...overrides };
  const config = { getOrThrow: jest.fn((key: string) => values[key]) };
  return new ZarinpalPaymentProvider(config as never);
}

function mockFetchOnce(status: number, body: unknown): void {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    status,
    json: async () => body,
  });
}

describe('ZarinpalPaymentProvider', () => {
  beforeEach(() => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn();
  });

  describe('capture', () => {
    it('happy path: posts the merchant id + converted amount, returns authority + StartPay redirect (sandbox host)', async () => {
      mockFetchOnce(200, { data: { code: 100, authority: 'AUTH-1' } });
      const provider = makeProvider();

      const session = await provider.capture({
        amountRial: 500_000,
        reservationId: 'res-1',
        callbackUrl: 'https://vaghty.example/callback',
        description: 'desc',
      });

      expect(session).toEqual({
        reference: 'AUTH-1',
        redirectUrl: 'https://sandbox.zarinpal.com/pg/StartPay/AUTH-1',
      });
      const [, options] = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(options.body);
      expect(body.merchant_id).toBe('merchant-123');
      expect(body.amount).toBe(500_000); // IRR: passthrough
    });

    it('converts through toGatewayAmount for TMN before sending', async () => {
      mockFetchOnce(200, { data: { code: 100, authority: 'AUTH-2' } });
      const provider = makeProvider({ 'currency.unit': 'TMN' });

      await provider.capture({
        amountRial: 500_000,
        reservationId: 'res-1',
        callbackUrl: '',
        description: '',
      });

      const [, options] = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(options.body);
      expect(body.amount).toBe(50_000);
    });

    it('uses the production host when sandbox=false', async () => {
      mockFetchOnce(200, { data: { code: 100, authority: 'AUTH-3' } });
      const provider = makeProvider({ 'payment.zarinpalSandbox': false });

      const session = await provider.capture({
        amountRial: 1,
        reservationId: 'r',
        callbackUrl: '',
        description: '',
      });
      expect(session.redirectUrl).toBe(
        'https://www.zarinpal.com/pg/StartPay/AUTH-3',
      );
    });

    it('a non-100 code (or missing authority) throws', async () => {
      mockFetchOnce(200, { data: { code: 101, message: 'already used' } });
      const provider = makeProvider();
      await expect(
        provider.capture({
          amountRial: 1,
          reservationId: 'r',
          callbackUrl: '',
          description: '',
        }),
      ).rejects.toThrow(/Zarinpal payment request failed/);
    });
  });

  describe('verify', () => {
    it('code 100 (newly verified) -> ok with refId', async () => {
      mockFetchOnce(200, { data: { code: 100, ref_id: 123456 } });
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 500_000,
      });
      expect(result).toMatchObject({
        status: 'verified',
        receiptRef: '123456',
      });
    });

    it('code 101 (already verified) is ALSO ok — idempotent re-verify, not a failure', async () => {
      mockFetchOnce(200, { data: { code: 101, ref_id: 999 } });
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 500_000,
      });
      expect(result.status).toBe('verified');
    });

    it('code -52 is transient (retryable)', async () => {
      mockFetchOnce(200, { data: { code: -52 } });
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 1,
      });
      expect(result).toMatchObject({ status: 'failed', transient: true });
    });

    it('an explicit decline code is a hard (non-transient) failure', async () => {
      mockFetchOnce(200, { data: { code: -9 } });
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 1,
      });
      expect(result).toMatchObject({ status: 'failed', transient: false });
    });

    it('a malformed response (no numeric code) is a hard failure, not a TypeError', async () => {
      mockFetchOnce(200, { data: {} });
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 1,
      });
      expect(result).toMatchObject({ status: 'failed', transient: false });
    });

    it('a network/timeout error is transient', async () => {
      (global.fetch as jest.Mock).mockRejectedValueOnce(
        new Error('network unreachable'),
      );
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 1,
      });
      expect(result).toMatchObject({ status: 'failed', transient: true });
    });

    it('a 5xx from the gateway is treated as transient (post() throws, verify catches)', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        status: 502,
        json: async () => ({}),
      });
      const provider = makeProvider();
      const result = await provider.verify({
        reference: 'AUTH-1',
        amountRial: 1,
      });
      expect(result).toMatchObject({ status: 'failed', transient: true });
    });

    it('converts the verify amount through toGatewayAmount too', async () => {
      mockFetchOnce(200, { data: { code: 100, ref_id: 1 } });
      const provider = makeProvider({ 'currency.unit': 'TMN' });
      await provider.verify({ reference: 'AUTH-1', amountRial: 500_000 });
      const [, options] = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(options.body);
      expect(body.amount).toBe(50_000);
    });
  });
});
