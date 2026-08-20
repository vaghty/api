import { PaymentVerificationProcessor } from './payment-verification.processor';
import { PaymentStatus } from '../../../common/enums';

function makeDeps() {
  const paymentRepository = {
    findById: jest.fn(),
    markFailed: jest.fn(),
  };
  const reservationsService = { confirmPayment: jest.fn() };
  const paymentProvider = { verify: jest.fn() };
  return { paymentRepository, reservationsService, paymentProvider };
}

function makeProcessor(
  deps: ReturnType<typeof makeDeps>,
): PaymentVerificationProcessor {
  return new PaymentVerificationProcessor(
    deps.paymentRepository as never,
    deps.reservationsService as never,
    deps.paymentProvider as never,
  );
}

function makeJob(paymentId: string) {
  return { data: { paymentId } } as never;
}

describe('PaymentVerificationProcessor', () => {
  it('a vanished payment is a no-op', async () => {
    const deps = makeDeps();
    deps.paymentRepository.findById.mockResolvedValue(null);
    const processor = makeProcessor(deps);
    await processor.process(makeJob('pay-1'));
    expect(deps.paymentProvider.verify).not.toHaveBeenCalled();
  });

  it('a payment already resolved (not PENDING) is a no-op', async () => {
    const deps = makeDeps();
    deps.paymentRepository.findById.mockResolvedValue({
      status: PaymentStatus.SUCCEEDED,
    });
    const processor = makeProcessor(deps);
    await processor.process(makeJob('pay-1'));
    expect(deps.paymentProvider.verify).not.toHaveBeenCalled();
  });

  it('a verified payment delegates to the SAME confirm routine as the callback', async () => {
    const deps = makeDeps();
    deps.paymentRepository.findById.mockResolvedValue({
      id: 'pay-1',
      status: PaymentStatus.PENDING,
      reservationId: 'res-1',
      gatewayReference: 'AUTH-1',
      amountRial: 100,
    });
    deps.paymentProvider.verify.mockResolvedValue({
      status: 'verified',
      receiptRef: 'REF-1',
      paidAmountRial: 100,
      gatewayWageRial: 0,
    });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('pay-1'));

    expect(deps.reservationsService.confirmPayment).toHaveBeenCalledWith({
      reservationId: 'res-1',
      paymentId: 'pay-1',
      refId: 'REF-1',
    });
  });

  it('verify still transient -> rethrows so BullMQ retries', async () => {
    const deps = makeDeps();
    deps.paymentRepository.findById.mockResolvedValue({
      id: 'pay-1',
      status: PaymentStatus.PENDING,
      reservationId: 'res-1',
      gatewayReference: 'AUTH-1',
      amountRial: 100,
    });
    deps.paymentProvider.verify.mockResolvedValue({
      status: 'failed',
      transient: true,
      reason: 'gateway timeout',
    });
    const processor = makeProcessor(deps);

    await expect(processor.process(makeJob('pay-1'))).rejects.toThrow();
    expect(deps.paymentRepository.markFailed).not.toHaveBeenCalled();
  });

  it('verify hard-fails -> marks the payment failed, does not throw', async () => {
    const deps = makeDeps();
    deps.paymentRepository.findById.mockResolvedValue({
      id: 'pay-1',
      status: PaymentStatus.PENDING,
      reservationId: 'res-1',
      gatewayReference: 'AUTH-1',
      amountRial: 100,
    });
    deps.paymentProvider.verify.mockResolvedValue({
      status: 'failed',
      transient: false,
      reason: 'declined',
    });
    const processor = makeProcessor(deps);

    await expect(processor.process(makeJob('pay-1'))).resolves.toBeUndefined();
    expect(deps.paymentRepository.markFailed).toHaveBeenCalledWith('pay-1');
  });
});
