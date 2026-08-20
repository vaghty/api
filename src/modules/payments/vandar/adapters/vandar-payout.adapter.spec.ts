import { VandarPayoutAdapter } from './vandar-payout.adapter';
import {
  PayoutSnapshot,
  PayoutSubmitResult,
} from '../../../../common/interfaces/payout.port';

type BearerCall = [string, string, Record<string, unknown>];

function makeDeps(settlementEnabled = true) {
  const http = {
    // Typed so `.mock.calls` destructuring below is not an `any` free-for-all.
    bearer: jest.fn<Promise<unknown>, BearerCall>(),
    businessPath: jest.fn(
      (t: string) => `https://api.vandar.io${t.replace(':business', 'vaghty')}`,
    ),
  };
  const config = {
    getOrThrow: jest.fn((key: string) =>
      key === 'payment.vandar.settlementEnabled'
        ? settlementEnabled
        : undefined,
    ),
  };
  return { http, config };
}

function makeAdapter(deps: ReturnType<typeof makeDeps>): VandarPayoutAdapter {
  return new VandarPayoutAdapter(deps.http as never, deps.config as never);
}

/**
 * Narrow an accepted result and hand back its snapshot. Typed narrowing
 * rather than `expect.objectContaining`, which is `any` and would let a
 * renamed field pass unnoticed.
 */
function acceptedSnapshot(result: PayoutSubmitResult): PayoutSnapshot {
  expect(result.status).toBe('accepted');
  if (result.status !== 'accepted') {
    throw new Error('expected the payout to be accepted');
  }
  return result.snapshot;
}

const request = {
  amountRial: 2_000_000,
  iban: 'IR260620000000203443585001',
  trackId: 'payout-1',
};

const accepted = (over: Record<string, unknown> = {}) => ({
  ok: true,
  data: {
    data: {
      settlement: [
        {
          id: 'stl-1',
          amount: 2_000_000,
          amount_toman: 200_000,
          wage_toman: 660,
          status: 'PENDING',
          receipt_url: 'https://vand.ar/abc',
          ...over,
        },
      ],
    },
  },
});

describe('VandarPayoutAdapter', () => {
  describe('submit', () => {
    it('sends the amount in TOMAN — settlement is the Toman endpoint', async () => {
      // The single most dangerous asymmetry in this integration: IPG takes
      // Rial and settlement takes Toman (docs/vandar.md §2).
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted());

      await makeAdapter(deps).submit(request);

      const [, , body] = deps.http.bearer.mock.calls[0];
      expect(body.amount).toBe(200_000);
    });

    it('passes our payout id as the gateway idempotency key', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted());
      await makeAdapter(deps).submit(request);
      const [, , body] = deps.http.bearer.mock.calls[0];
      expect(body.track_id).toBe('payout-1');
    });

    it('tags the transfer as a service purchase', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted());
      await makeAdapter(deps).submit(request);
      const [, , body] = deps.http.bearer.mock.calls[0];
      expect(body.reason_code).toBe('19');
    });

    it('refuses a Rial amount that is not a whole number of Toman', async () => {
      // Rounding would make the payout disagree with the ledger.
      const deps = makeDeps();
      await expect(
        makeAdapter(deps).submit({ ...request, amountRial: 2_000_005 }),
      ).rejects.toThrow(/not a whole number of Toman/);
      expect(deps.http.bearer).not.toHaveBeenCalled();
    });

    it('reads the amount back from the Toman field, converted', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted());
      const snapshot = acceptedSnapshot(
        await makeAdapter(deps).submit(request),
      );
      expect(snapshot).toMatchObject({
        amountRial: 2_000_000,
        wageRial: 6_600,
        gatewayId: 'stl-1',
        state: 'pending',
      });
    });

    it('only asks for instant settlement when instant was requested', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted());

      await makeAdapter(deps).submit(request);
      let [, , body] = deps.http.bearer.mock.calls[0];
      expect(body.is_instant).toBeUndefined();

      await makeAdapter(deps).submit({ ...request, instant: true });
      [, , body] = deps.http.bearer.mock.calls[1];
      expect(body.is_instant).toBe(true);
    });

    it('reports an insufficient balance as permanent, not retryable', async () => {
      // A treasury problem: retrying cannot conjure funds.
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({
        ok: false,
        transient: false,
        code: 'not_enough_resource',
        message: 'کسری موجودی',
        httpStatus: 400,
      });

      await expect(makeAdapter(deps).submit(request)).resolves.toMatchObject({
        status: 'rejected',
        transient: false,
        code: 'not_enough_resource',
      });
    });

    it('rejects cleanly when settlement is not provisioned, without calling out', async () => {
      const deps = makeDeps(false);
      await expect(makeAdapter(deps).submit(request)).resolves.toMatchObject({
        status: 'rejected',
        transient: false,
        code: 'capability_not_provisioned',
      });
      expect(deps.http.bearer).not.toHaveBeenCalled();
    });

    it('does not claim acceptance when the response carries no settlement', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({ ok: true, data: { data: {} } });
      await expect(makeAdapter(deps).submit(request)).resolves.toMatchObject({
        status: 'rejected',
        code: 'vandar_malformed_response',
      });
    });
  });

  describe('state mapping', () => {
    it.each([
      ['DONE', 'done'],
      ['CANCELED', 'canceled'],
      ['RETURNED', 'returned'],
      ['PENDING', 'pending'],
    ])('maps %s to %s', async (status, expected) => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted({ status }));
      const snapshot = acceptedSnapshot(
        await makeAdapter(deps).submit(request),
      );
      expect(snapshot.state).toBe(expected);
    });

    it('treats an unrecognised status as still in flight, never as done', async () => {
      // Guessing "done" would release a payout that never landed.
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue(accepted({ status: 'SOMETHING_NEW' }));
      const snapshot = acceptedSnapshot(
        await makeAdapter(deps).submit(request),
      );
      expect(snapshot.state).toBe('pending');
    });
  });

  describe('inquire', () => {
    it('returns a snapshot for a known track id', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({
        ok: true,
        data: {
          data: {
            settlement: { id: 'stl-1', amount_toman: 50_000, status: 'DONE' },
          },
        },
      });
      await expect(
        makeAdapter(deps).inquire('payout-1'),
      ).resolves.toMatchObject({
        state: 'done',
        amountRial: 500_000,
      });
    });

    it('handles the array-wrapped variant of the same payload', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({
        ok: true,
        data: {
          data: {
            settlement: [{ id: 'stl-1', amount_toman: 50_000, status: 'DONE' }],
          },
        },
      });
      await expect(
        makeAdapter(deps).inquire('payout-1'),
      ).resolves.toMatchObject({
        state: 'done',
      });
    });

    it('returns null rather than guessing when the inquiry fails', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({
        ok: false,
        transient: true,
        code: 'x',
        message: 'y',
        httpStatus: 500,
      });
      await expect(makeAdapter(deps).inquire('payout-1')).resolves.toBeNull();
    });

    it('returns null when settlement is not provisioned', async () => {
      const deps = makeDeps(false);
      await expect(makeAdapter(deps).inquire('payout-1')).resolves.toBeNull();
    });
  });

  describe('bankHealth', () => {
    it('maps the bank list, defaulting an absent flag to active', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({
        ok: true,
        data: {
          data: [
            { name: 'بانک مرکزی', code: '010', a2a: { is_active: false } },
            { name: 'بانک ملت', code: '012' },
          ],
        },
      });
      await expect(makeAdapter(deps).bankHealth()).resolves.toEqual([
        { name: 'بانک مرکزی', code: '010', active: false },
        { name: 'بانک ملت', code: '012', active: true },
      ]);
    });

    it('returns an empty list when the call fails', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({
        ok: false,
        transient: true,
        code: 'x',
        message: 'y',
        httpStatus: 500,
      });
      await expect(makeAdapter(deps).bankHealth()).resolves.toEqual([]);
    });
  });

  describe('cancel', () => {
    it('reports success only when the gateway accepted the cancellation', async () => {
      const deps = makeDeps();
      deps.http.bearer.mockResolvedValue({ ok: true, data: {} });
      await expect(makeAdapter(deps).cancel('payout-1')).resolves.toBe(true);

      deps.http.bearer.mockResolvedValue({
        ok: false,
        transient: false,
        code: 'x',
        message: 'y',
        httpStatus: 400,
      });
      await expect(makeAdapter(deps).cancel('payout-1')).resolves.toBe(false);
    });

    it('cannot cancel when settlement is not provisioned', async () => {
      const deps = makeDeps(false);
      await expect(makeAdapter(deps).cancel('payout-1')).resolves.toBe(false);
    });
  });
});
