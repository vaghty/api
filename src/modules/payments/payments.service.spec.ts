import { PaymentsService } from './payments.service';
import { Reservation } from '../reservations/entities/reservation.entity';
import { PaymentStatus } from '../../common/enums';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

const CONFIG_VALUES: Record<string, string> = {
  'uploads.publicBaseUrl': 'https://vaghty.example',
  'frontend.paymentSuccessUrl': 'https://web.example/payment/success',
  'frontend.paymentFailureUrl': 'https://web.example/payment/failure',
};

function makeConfig() {
  return { getOrThrow: jest.fn((key: string) => CONFIG_VALUES[key]) } as never;
}

/**
 * A 300,000 Rial service on which the client put down 90,000 (the 30% floor)
 * plus a 9,000 guarantee fee. What gets CHARGED is 99,000 — not the service
 * price, which under the deposit model is only what the booking is worth.
 */
function makeReservation(): Reservation {
  return {
    id: 'res-1',
    providerId: 'provider-1',
    clientId: 'client-1',
    totalPriceRial: 300_000,
    depositRial: 90_000,
    guaranteeFeeRial: 9_000,
    remainderRial: 210_000,
  } as Reservation;
}

function makeDeps() {
  const paymentRepository = {
    findByReservationId: jest.fn().mockResolvedValue(null),
    findByGatewayReference: jest.fn(),
    insertForReservation: jest.fn(),
    updateForRetriedSession: jest.fn(),
    markFailed: jest.fn(),
    findByIdWithReservation: jest.fn(),
  };
  const paymentProvider = {
    capture: jest.fn().mockResolvedValue({
      reference: 'AUTH-1',
      redirectUrl: 'https://gateway/pay',
    }),
    verify: jest.fn(),
  };
  const reservationsService = {
    confirmPayment: jest.fn(),
  };
  const settlementRequests = {
    attachPayment: jest.fn().mockResolvedValue(undefined),
    findByPaymentId: jest.fn().mockResolvedValue(null),
  };
  const paymentVerificationProducer = {
    scheduleRetry: jest.fn(),
  };
  return {
    paymentRepository,
    settlementRequests,
    paymentProvider,
    reservationsService,
    paymentVerificationProducer,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): PaymentsService {
  return new PaymentsService(
    deps.paymentRepository as never,
    deps.paymentProvider as never,
    makeConfig(),
    deps.reservationsService as never,
    deps.paymentVerificationProducer as never,
    deps.settlementRequests as never,
  );
}

describe('PaymentsService', () => {
  describe('createSession (opens a gateway capture)', () => {
    it('an already-SUCCEEDED payment cannot be re-sessioned', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByReservationId.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.SUCCEEDED,
      });
      const service = makeService(deps);
      await expect(
        service.createSession(makeReservation()),
      ).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      expect(deps.paymentProvider.capture).not.toHaveBeenCalled();
    });

    it('no existing payment -> creates a gateway session and inserts a new pending row', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      const result = await service.createSession(makeReservation());

      expect(result.redirectUrl).toBe('https://gateway/pay');
      expect(deps.paymentProvider.capture).toHaveBeenCalledWith(
        expect.objectContaining({
          // Deposit + guarantee fee, raw Rial, unconverted at this edge.
          amountRial: 99_000,
          reservationId: 'res-1',
        }),
      );
      expect(deps.paymentRepository.insertForReservation).toHaveBeenCalledWith(
        expect.objectContaining({
          reservationId: 'res-1',
          amountRial: 99_000,
          gatewayReference: 'AUTH-1',
        }),
      );
      expect(
        deps.paymentRepository.updateForRetriedSession,
      ).not.toHaveBeenCalled();
    });

    it('a PENDING existing payment is refreshed with a new session rather than double-inserted', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByReservationId.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
      });
      const service = makeService(deps);

      await service.createSession(makeReservation());

      expect(
        deps.paymentRepository.updateForRetriedSession,
      ).toHaveBeenCalledWith('pay-1', 'AUTH-1');
      expect(
        deps.paymentRepository.insertForReservation,
      ).not.toHaveBeenCalled();
    });
  });

  describe('getById', () => {
    it('missing payment -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByIdWithReservation.mockResolvedValue(null);
      const service = makeService(deps);
      const user: JwtPayload = {
        sub: 'client-1',
        role: 'client',
        phone: '+989120000001',
      };
      await expect(service.getById('pay-x', user)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('a caller who is neither the reservation client, provider, nor admin -> FORBIDDEN_NOT_OWNER', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByIdWithReservation.mockResolvedValue({
        id: 'pay-1',
        reservation: { clientId: 'client-1', providerId: 'provider-1' },
      });
      const service = makeService(deps);
      const stranger: JwtPayload = {
        sub: 'someone-else',
        role: 'client',
        phone: '+989120000099',
      };
      await expect(service.getById('pay-1', stranger)).rejects.toMatchObject({
        code: 'FORBIDDEN_NOT_OWNER',
      });
    });

    it('the owning client can read it', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByIdWithReservation.mockResolvedValue({
        id: 'pay-1',
        reservation: { clientId: 'client-1', providerId: 'provider-1' },
      });
      const service = makeService(deps);
      const owner: JwtPayload = {
        sub: 'client-1',
        role: 'client',
        phone: '+989120000001',
      };
      await expect(service.getById('pay-1', owner)).resolves.toBeDefined();
    });

    it('an admin can read any payment', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByIdWithReservation.mockResolvedValue({
        id: 'pay-1',
        reservation: { clientId: 'client-1', providerId: 'provider-1' },
      });
      const service = makeService(deps);
      const admin: JwtPayload = {
        sub: 'admin-1',
        role: 'admin',
        phone: '+989000000000',
      };
      await expect(service.getById('pay-1', admin)).resolves.toBeDefined();
    });
  });

  /**
   * The JSON transport the frontend callback page uses.
   *
   * `handleCallback` above covers the same money path through the redirect
   * transport; these assert the parts that are specific to answering a page
   * rather than steering a browser — chiefly that `pending` stays its own
   * state all the way to the client. Collapsing it into `failed` would tell a
   * payer whose money may already have moved that it had not, and the obvious
   * response to that is to pay again.
   */
  describe('settleCallback', () => {
    it("returns 'unknown' for a token that matches no payment", async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.settleCallback('vandar', 'nope', 'OK'),
      ).resolves.toEqual({ state: 'unknown' });
    });

    it('carries the reservation id back on success, so the page need not remember it', async () => {
      // This is what removes the flow's dependency on a localStorage handoff
      // written before the redirect — which is lost whenever the gateway
      // returns the payer in a different browser context.
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 603_000,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'verified',
        receiptRef: 'REF-1',
        paidAmountRial: 603_000,
        gatewayWageRial: 0,
      });
      const service = makeService(deps);
      await expect(
        service.settleCallback('vandar', 'TOKEN-1', 'OK'),
      ).resolves.toEqual({
        state: 'succeeded',
        paymentId: 'pay-1',
        reservationId: 'res-1',
        amountRial: 603_000,
      });
    });

    it("reports a transient verify failure as 'pending', never as 'failed'", async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'failed',
        transient: true,
        reason: 'timeout',
      });
      const service = makeService(deps);
      const outcome = await service.settleCallback('vandar', 'TOKEN-1', 'OK');
      expect(outcome.state).toBe('pending');
      // The money may have moved, so the row must NOT be closed as failed.
      expect(deps.paymentRepository.markFailed).not.toHaveBeenCalled();
    });

    it("treats Vandar's FAILED as an abort without calling the gateway", async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      const service = makeService(deps);
      const outcome = await service.settleCallback('vandar', 'TOKEN-1', 'FAILED');
      expect(outcome.state).toBe('failed');
      expect(deps.paymentProvider.verify).not.toHaveBeenCalled();
    });

    it('a browser-supplied OK can never by itself make a payment succeed', async () => {
      // The whole security property of this endpoint in one assertion: the
      // status in the URL came through the payer's browser and is forgeable.
      // It gates only the abort shortcut; success requires the gateway's own
      // server-to-server answer (docs/vandar.md §4.2).
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'failed',
        transient: false,
        reason: 'not paid',
      });
      const service = makeService(deps);
      const outcome = await service.settleCallback('vandar', 'TOKEN-1', 'OK');
      expect(outcome.state).toBe('failed');
      expect(deps.reservationsService.confirmPayment).not.toHaveBeenCalled();
    });
  });

  describe('handleCallback', () => {
    it('an unknown authority redirects to the failure URL without throwing (no internal-state oracle)', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue(null);
      const service = makeService(deps);
      const url = await service.handleCallback(
        'zarinpal',
        'unknown-authority',
        'OK',
      );
      expect(url).toBe('https://web.example/payment/failure');
    });

    it('an already-SUCCEEDED payment is an idempotent no-op that redirects to success', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.SUCCEEDED,
      });
      const service = makeService(deps);
      const url = await service.handleCallback('zarinpal', 'AUTH-1', 'OK');
      expect(url).toBe('https://web.example/payment/success');
      expect(deps.paymentProvider.verify).not.toHaveBeenCalled();
    });

    it('status !== OK (user aborted) marks the payment failed and redirects to failure', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      const service = makeService(deps);
      const url = await service.handleCallback('zarinpal', 'AUTH-1', 'NOK');
      expect(url).toBe('https://web.example/payment/failure');
      expect(deps.paymentRepository.markFailed).toHaveBeenCalledWith('pay-1');
      expect(deps.paymentProvider.verify).not.toHaveBeenCalled();
    });

    it('a verified payment confirms the reservation and redirects to success', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'verified',
        receiptRef: 'REF-1',
        paidAmountRial: 777_000,
        gatewayWageRial: 0,
      });
      const service = makeService(deps);

      const url = await service.handleCallback('zarinpal', 'AUTH-1', 'OK');

      expect(deps.reservationsService.confirmPayment).toHaveBeenCalledWith({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'REF-1',
        // Passed through so the ledger records cash NET of the gateway's cut.
        gatewayWageRial: 0,
      });
      expect(url).toBe('https://web.example/payment/success');
    });

    it('records the receipt reference the gateway returned', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'verified',
        receiptRef: 'AUTH-1',
        paidAmountRial: 777_000,
        gatewayWageRial: 0,
      });
      const service = makeService(deps);

      await service.handleCallback('zarinpal', 'AUTH-1', 'OK');

      expect(deps.reservationsService.confirmPayment).toHaveBeenCalledWith(
        expect.objectContaining({ refId: 'AUTH-1' }),
      );
    });

    it('verify transient=true schedules a retry and redirects to a "pending" success variant', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'failed',
        transient: true,
        reason: 'gateway timeout',
      });
      const service = makeService(deps);

      const url = await service.handleCallback('zarinpal', 'AUTH-1', 'OK');

      expect(
        deps.paymentVerificationProducer.scheduleRetry,
      ).toHaveBeenCalledWith('pay-1');
      expect(url).toContain('https://web.example/payment/success');
      expect(url).toContain('status=pending');
      expect(deps.reservationsService.confirmPayment).not.toHaveBeenCalled();
    });

    it('verify hard failure marks the payment failed and redirects to failure', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 100,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'failed',
        transient: false,
        reason: 'declined',
      });
      const service = makeService(deps);

      const url = await service.handleCallback('zarinpal', 'AUTH-1', 'OK');

      expect(deps.paymentRepository.markFailed).toHaveBeenCalledWith('pay-1');
      expect(url).toBe('https://web.example/payment/failure');
    });

    it('the amount passed to verify() is the RAW stored amountRial, never pre-converted', async () => {
      const deps = makeDeps();
      deps.paymentRepository.findByGatewayReference.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.PENDING,
        reservationId: 'res-1',
        amountRial: 777_000,
      });
      deps.paymentProvider.verify.mockResolvedValue({
        status: 'failed',
        transient: false,
        reason: 'declined',
      });
      const service = makeService(deps);

      await service.handleCallback('zarinpal', 'AUTH-1', 'OK');

      expect(deps.paymentProvider.verify).toHaveBeenCalledWith({
        reference: 'AUTH-1',
        amountRial: 777_000,
      });
    });
  });
});
