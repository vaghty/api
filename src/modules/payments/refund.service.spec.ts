import { RefundService } from './refund.service';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  LedgerAccountKind,
  PaymentStatus,
  RefundRequestStatus,
} from '../../common/enums';

/**
 * Reads a posted journal entry off the ledger mock with a real type, rather
 * than indexing into `any` — which would let a typo in a property name pass
 * silently and make the assertion vacuously true.
 */
interface PostedLeg {
  kind: string;
  ownerId: string | null;
  amountRial: number;
}
interface PostedEntry {
  kind: string;
  idempotencyKey: string;
  legs: PostedLeg[];
}
function postedEntry(ledger: { post: jest.Mock }, callIndex = 0): PostedEntry {
  const call = ledger.post.mock.calls[callIndex] as unknown[];
  return call[0] as PostedEntry;
}

function makeDeps() {
  const em = { marker: 'em' };
  return {
    em,
    dataSource: {
      transaction: jest.fn((fn: (m: unknown) => Promise<unknown>) => fn(em)),
    },
    refunds: {
      sumRefundedForPayment: jest.fn().mockResolvedValue(0),
      insert: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: 'refund-1', ...data }),
        ),
      update: jest.fn().mockResolvedValue(undefined),
      findById: jest.fn().mockResolvedValue({
        id: 'refund-1',
        status: RefundRequestStatus.SUCCEEDED,
        amountRial: 500_000,
      }),
    },
    payments: {
      findByIdWithReservation: jest.fn().mockResolvedValue({
        id: 'pay-1',
        reservationId: 'res-1',
        status: PaymentStatus.SUCCEEDED,
        amountRial: 1_000_000,
        gatewayReference: 'gw-ref',
        gatewayVerificationRef: 'gw-verify',
        reservation: { clientId: 'client-1' },
      }),
    },
    ledger: { post: jest.fn().mockResolvedValue(undefined) },
    gateway: {
      submit: jest.fn().mockResolvedValue({
        status: 'accepted',
        snapshot: { gatewayRefundId: 'vr-1', wageRial: 12_000, state: 'done' },
      }),
      inquire: jest.fn(),
    },
  };
}

function makeService(
  deps: ReturnType<typeof makeDeps>,
  gateway: unknown = deps.gateway,
): RefundService {
  return new RefundService(
    deps.dataSource as never,
    deps.refunds as never,
    deps.payments as never,
    deps.ledger as never,
    gateway as never,
  );
}

const input = { paymentId: 'pay-1', adminId: 'admin-1' };

describe('RefundService', () => {
  it('rejects a payment that does not exist', async () => {
    const deps = makeDeps();
    deps.payments.findByIdWithReservation.mockResolvedValue(null);
    await expect(makeService(deps).refund(input)).rejects.toThrow(
      DomainException,
    );
  });

  it('refuses to refund a payment that never succeeded', async () => {
    const deps = makeDeps();
    deps.payments.findByIdWithReservation.mockResolvedValue({
      id: 'pay-1',
      status: PaymentStatus.PENDING,
      amountRial: 1_000_000,
      reservation: { clientId: 'client-1' },
    });
    await expect(makeService(deps).refund(input)).rejects.toMatchObject({
      code: 'REFUND_WINDOW_CLOSED',
    });
  });

  it('defaults to everything still refundable', async () => {
    const deps = makeDeps();
    deps.refunds.sumRefundedForPayment.mockResolvedValue(300_000);
    await makeService(deps).refund(input);

    expect(deps.refunds.insert).toHaveBeenCalledWith(
      expect.objectContaining({ amountRial: 700_000 }),
      deps.em,
    );
  });

  it('rejects an amount above what is left to refund', async () => {
    const deps = makeDeps();
    deps.refunds.sumRefundedForPayment.mockResolvedValue(900_000);
    await expect(
      makeService(deps).refund({ ...input, amountRial: 200_000 }),
    ).rejects.toMatchObject({ code: 'REFUND_WINDOW_CLOSED' });
    expect(deps.ledger.post).not.toHaveBeenCalled();
  });

  it('rejects a zero or negative amount', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).refund({ ...input, amountRial: 0 }),
    ).rejects.toMatchObject({ code: 'REFUND_WINDOW_CLOSED' });
  });

  it('debits the client wallet and credits cash, in one balanced entry', async () => {
    const deps = makeDeps();
    await makeService(deps).refund({ ...input, amountRial: 400_000 });

    const entry = postedEntry(deps.ledger, 0);
    expect(entry.idempotencyKey).toBe('refund:refund-1');
    expect(entry.legs).toEqual([
      expect.objectContaining({
        kind: LedgerAccountKind.CLIENT_WALLET,
        ownerId: 'client-1',
        amountRial: 400_000,
      }),
      expect.objectContaining({
        kind: LedgerAccountKind.CASH_VANDAR,
        amountRial: -400_000,
      }),
    ]);
    expect(entry.legs.reduce((s, l) => s + l.amountRial, 0)).toBe(0);
  });

  it('sends the verification reference, not the raw gateway reference', async () => {
    // Vandar refunds are keyed to the *verified* transaction id; the
    // pre-verification reference would be rejected.
    const deps = makeDeps();
    await makeService(deps).refund(input);
    expect(deps.gateway.submit).toHaveBeenCalledWith(
      expect.objectContaining({ gatewayTransactionId: 'gw-verify' }),
    );
  });

  it('records the gateway wage and marks it succeeded when the gateway is done', async () => {
    const deps = makeDeps();
    await makeService(deps).refund(input);
    expect(deps.refunds.update).toHaveBeenCalledWith('refund-1', {
      gatewayRefundId: 'vr-1',
      wageRial: 12_000,
      status: RefundRequestStatus.SUCCEEDED,
    });
  });

  it('leaves the request pending when the gateway has only accepted it', async () => {
    const deps = makeDeps();
    deps.gateway.submit.mockResolvedValue({
      status: 'accepted',
      snapshot: { gatewayRefundId: 'vr-1', wageRial: 0, state: 'pending' },
    });
    await makeService(deps).refund(input);
    expect(deps.refunds.update).toHaveBeenCalledWith(
      'refund-1',
      expect.objectContaining({ status: RefundRequestStatus.PENDING }),
    );
  });

  it('reverses the ledger when the gateway rejects the refund', async () => {
    // Otherwise the client's credit would show as spent on a refund that
    // never actually moved any money.
    const deps = makeDeps();
    deps.gateway.submit.mockResolvedValue({
      status: 'rejected',
      transient: false,
      code: 'not_enough_resource',
      reason: 'insufficient business balance',
    });
    await makeService(deps).refund({ ...input, amountRial: 400_000 });

    expect(deps.refunds.update).toHaveBeenCalledWith(
      'refund-1',
      { status: RefundRequestStatus.FAILED },
      deps.em,
    );
    const reversal = postedEntry(deps.ledger, 1);
    expect(reversal.idempotencyKey).toBe('refund-reversal:refund-1');
    expect(reversal.legs).toEqual([
      expect.objectContaining({
        kind: LedgerAccountKind.CASH_VANDAR,
        amountRial: 400_000,
      }),
      expect.objectContaining({
        kind: LedgerAccountKind.CLIENT_WALLET,
        amountRial: -400_000,
      }),
    ]);
  });

  it('fails closed when the bound gateway cannot refund at all', async () => {
    // Zarinpal implements no refund port. Silently succeeding would tell an
    // admin money went back when nothing left the platform.
    const deps = makeDeps();
    await makeService(deps, null).refund(input);
    expect(deps.refunds.update).toHaveBeenCalledWith(
      'refund-1',
      { status: RefundRequestStatus.FAILED },
      deps.em,
    );
    expect(deps.ledger.post).toHaveBeenCalledTimes(2);
  });
});
