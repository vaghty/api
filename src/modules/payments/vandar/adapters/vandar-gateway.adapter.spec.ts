import { VandarGatewayAdapter } from './vandar-gateway.adapter';

const CONFIG: Record<string, unknown> = {
  'payment.vandar.ipgMinAmountRial': 16_200,
  'payment.vandar.ipgBaseUrl': 'https://ipg.vandar.io',
};

function makeDeps() {
  const http = { postIpg: jest.fn() };
  const config = { getOrThrow: jest.fn((key: string) => CONFIG[key]) };
  return { http, config };
}

function makeAdapter(deps: ReturnType<typeof makeDeps>): VandarGatewayAdapter {
  return new VandarGatewayAdapter(deps.http as never, deps.config as never);
}

const okBody = (data: unknown) => ({ ok: true, data });
const failBody = (
  over: Partial<{ transient: boolean; code: string; message: string }> = {},
) => ({
  ok: false,
  transient: false,
  code: 'vandar_validation_failed',
  message: 'rejected',
  httpStatus: 422,
  ...over,
});

describe('VandarGatewayAdapter', () => {
  describe('capture', () => {
    const input = {
      amountRial: 2_650_000,
      reservationId: 'res-1',
      callbackUrl: 'https://vaghty.com/api/v1/payments/callback/gateway',
      description: 'Vaghty reservation res-1',
    };

    it('opens a session and builds the redirect from the returned token', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, token: 'TOK-1' }),
      );

      await expect(makeAdapter(deps).capture(input)).resolves.toEqual({
        reference: 'TOK-1',
        redirectUrl: 'https://ipg.vandar.io/v4/TOK-1',
      });
    });

    it('sends the amount in RIAL, unconverted — IPG is the Rial endpoint', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, token: 'TOK-1' }),
      );

      await makeAdapter(deps).capture(input);

      const [, body] = deps.http.postIpg.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(body.amount).toBe(2_650_000);
    });

    it('rejects an amount below the gateway minimum before calling out', async () => {
      // 16,200 Rial, not the 1,000 Vandar's docs claim (docs/vandar.md §3.1).
      const deps = makeDeps();
      await expect(
        makeAdapter(deps).capture({ ...input, amountRial: 16_199 }),
      ).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_BELOW_MINIMUM' });
      expect(deps.http.postIpg).not.toHaveBeenCalled();
    });

    it('accepts an amount exactly at the minimum', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, token: 'TOK-1' }),
      );
      await expect(
        makeAdapter(deps).capture({ ...input, amountRial: 16_200 }),
      ).resolves.toMatchObject({ reference: 'TOK-1' });
    });

    it('truncates an over-long description rather than being rejected for it', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, token: 'TOK-1' }),
      );
      await makeAdapter(deps).capture({
        ...input,
        description: 'x'.repeat(400),
      });
      const [, body] = deps.http.postIpg.mock.calls[0] as [
        string,
        Record<string, string>,
      ];
      expect(body.description).toHaveLength(255);
    });

    it('reports a transient gateway failure distinctly from a permanent one', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(failBody({ transient: true }));
      await expect(makeAdapter(deps).capture(input)).rejects.toMatchObject({
        code: 'GATEWAY_UNAVAILABLE',
      });
    });

    it('throws when the gateway answers success but returns no token', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(okBody({ status: 1 }));
      await expect(makeAdapter(deps).capture(input)).rejects.toBeDefined();
    });
  });

  describe('verify', () => {
    const input = { reference: 'TOK-1', amountRial: 2_650_000 };

    it('reports a verified payment with its receipt and the gateway wage', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, amount: '2650000', wage: '500', transId: 12345 }),
      );

      await expect(makeAdapter(deps).verify(input)).resolves.toEqual({
        status: 'verified',
        receiptRef: '12345',
        paidAmountRial: 2_650_000,
        gatewayWageRial: 500,
        cardMask: undefined,
      });
    });

    it('treats a transient failure as retryable without consulting inquiry', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(failBody({ transient: true }));

      await expect(makeAdapter(deps).verify(input)).resolves.toMatchObject({
        status: 'failed',
        transient: true,
      });
      expect(deps.http.postIpg).toHaveBeenCalledTimes(1);
    });

    describe('the once-only verify trap', () => {
      it('falls through to inquiry and still confirms a payment whose verify was already consumed', async () => {
        // Vandar answers verify exactly once. A crash between their commit and
        // ours must not turn a paid booking into a failed one.
        const deps = makeDeps();
        deps.http.postIpg
          .mockResolvedValueOnce(failBody({ message: 'already verified' }))
          .mockResolvedValueOnce(
            okBody({ status: 1, code: 2, amount: '2650000', transId: 999 }),
          );

        await expect(makeAdapter(deps).verify(input)).resolves.toEqual({
          status: 'verified',
          receiptRef: '999',
          paidAmountRial: 2_650_000,
          gatewayWageRial: 0,
        });
      });

      it('reports still-awaiting-confirmation as retryable', async () => {
        const deps = makeDeps();
        deps.http.postIpg
          .mockResolvedValueOnce(failBody())
          .mockResolvedValueOnce(okBody({ status: 1, code: 1 }));

        await expect(makeAdapter(deps).verify(input)).resolves.toMatchObject({
          status: 'failed',
          transient: true,
        });
      });

      it('confirms a genuine failure when inquiry agrees the payment never happened', async () => {
        const deps = makeDeps();
        deps.http.postIpg
          .mockResolvedValueOnce(failBody({ message: 'declined' }))
          .mockResolvedValueOnce(okBody({ status: 1, code: 4 }));

        await expect(makeAdapter(deps).verify(input)).resolves.toMatchObject({
          status: 'failed',
          transient: false,
        });
      });

      it('stays retryable when the inquiry itself could not be reached', async () => {
        const deps = makeDeps();
        deps.http.postIpg
          .mockResolvedValueOnce(failBody())
          .mockResolvedValueOnce(failBody({ transient: true }));

        await expect(makeAdapter(deps).verify(input)).resolves.toMatchObject({
          status: 'failed',
          transient: true,
        });
      });
    });
  });

  describe('inquire', () => {
    it.each([
      [2, 'paid'],
      [1, 'awaiting_confirmation'],
      [0, 'not_paid'],
      [3, 'not_paid'],
      [4, 'not_paid'],
    ])('maps transaction code %i to %s', async (code, expected) => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, code, amount: '1000', transId: 7 }),
      );
      const result = await makeAdapter(deps).inquire({ reference: 'TOK-1' });
      expect(result.status).toBe(expected);
    });

    it('reports an unrecognised code as unknown rather than guessing', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(okBody({ status: 1, code: 99 }));
      await expect(
        makeAdapter(deps).inquire({ reference: 'TOK-1' }),
      ).resolves.toMatchObject({ status: 'unknown', transient: false });
    });

    it('propagates transience when the gateway is unreachable', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(failBody({ transient: true }));
      await expect(
        makeAdapter(deps).inquire({ reference: 'TOK-1' }),
      ).resolves.toMatchObject({ status: 'unknown', transient: true });
    });

    it('parses the amount whether it arrives as a string or a number', async () => {
      const deps = makeDeps();
      deps.http.postIpg.mockResolvedValue(
        okBody({ status: 1, code: 2, amount: 2650000, transId: 7 }),
      );
      await expect(
        makeAdapter(deps).inquire({ reference: 'TOK-1' }),
      ).resolves.toMatchObject({ paidAmountRial: 2_650_000 });
    });
  });
});
