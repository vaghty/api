import { PaymentVerificationProducer } from './payment-verification.producer';

describe('PaymentVerificationProducer', () => {
  it('scheduleRetry adds a job keyed by the deterministic payverify-{paymentId} jobId', async () => {
    const queue = { add: jest.fn() };
    const producer = new PaymentVerificationProducer(queue as never);

    await producer.scheduleRetry('pay-1');

    expect(queue.add).toHaveBeenCalledWith(
      'verify-payment',
      { paymentId: 'pay-1' },
      { jobId: 'payverify-pay-1' },
    );
  });
});
