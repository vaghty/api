import { HoldExpiryProducer } from './hold-expiry.producer';

function makeQueue() {
  return { add: jest.fn(), getJob: jest.fn() };
}

describe('HoldExpiryProducer', () => {
  describe('schedule', () => {
    it('adds a delayed job with the deterministic jobId', async () => {
      const queue = makeQueue();
      const producer = new HoldExpiryProducer(queue as never);

      await producer.schedule('res-1', 600_000);

      expect(queue.add).toHaveBeenCalledWith(
        'expire-hold',
        { reservationId: 'res-1' },
        { jobId: 'hold-res-1', delay: 600_000 },
      );
    });
  });

  describe('cancel', () => {
    it('no job exists -> no-op, never calls remove', async () => {
      const queue = makeQueue();
      queue.getJob.mockResolvedValue(null);
      const producer = new HoldExpiryProducer(queue as never);

      await producer.cancel('res-1');
      expect(queue.getJob).toHaveBeenCalledWith('hold-res-1');
    });

    it('an existing job is removed', async () => {
      const queue = makeQueue();
      const remove = jest.fn().mockResolvedValue(undefined);
      queue.getJob.mockResolvedValue({ remove });
      const producer = new HoldExpiryProducer(queue as never);

      await producer.cancel('res-1');
      expect(remove).toHaveBeenCalled();
    });

    it('a job already active (remove() throws) is swallowed, never propagates', async () => {
      const queue = makeQueue();
      const remove = jest.fn().mockRejectedValue(new Error('job is locked'));
      queue.getJob.mockResolvedValue({ remove });
      const producer = new HoldExpiryProducer(queue as never);

      await expect(producer.cancel('res-1')).resolves.toBeUndefined();
    });
  });
});
