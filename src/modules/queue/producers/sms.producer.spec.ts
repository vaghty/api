import { SmsProducer } from './sms.producer';

describe('SmsProducer', () => {
  it('enqueue adds a job keyed by the deterministic sms-{notificationId} jobId', async () => {
    const queue = { add: jest.fn() };
    const producer = new SmsProducer(queue as never);

    await producer.enqueue('notif-1');

    expect(queue.add).toHaveBeenCalledWith(
      'send-sms',
      { notificationId: 'notif-1' },
      { jobId: 'sms-notif-1' },
    );
  });
});
