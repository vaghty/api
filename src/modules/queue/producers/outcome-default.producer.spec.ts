import { OutcomeDefaultProducer } from './outcome-default.producer';

function makeQueue() {
  return { add: jest.fn(), getJob: jest.fn() };
}
function makeConfig(windowHours = 48) {
  return { getOrThrow: jest.fn().mockReturnValue(windowHours) };
}

describe('OutcomeDefaultProducer', () => {
  describe('schedule', () => {
    it('delay is endTime + windowHours - now', async () => {
      const queue = makeQueue();
      const producer = new OutcomeDefaultProducer(
        queue as never,
        makeConfig(48) as never,
      );
      const now = new Date('2026-08-10T09:30:00Z');
      const endTime = new Date('2026-08-10T09:30:00Z'); // fires exactly at endTime + 48h

      await producer.schedule('res-1', endTime, now);

      expect(queue.add).toHaveBeenCalledWith(
        'default-outcome',
        { reservationId: 'res-1' },
        { jobId: 'outcome-res-1', delay: 48 * 3_600_000 },
      );
    });

    it('a delay that would be negative is clamped to 0, never scheduled in the past', async () => {
      const queue = makeQueue();
      const producer = new OutcomeDefaultProducer(
        queue as never,
        makeConfig(48) as never,
      );
      const endTime = new Date('2026-08-01T00:00:00Z');
      const now = new Date('2026-09-01T00:00:00Z'); // now is already well past endTime+window

      await producer.schedule('res-1', endTime, now);

      expect(queue.add).toHaveBeenCalledWith(
        'default-outcome',
        { reservationId: 'res-1' },
        { jobId: 'outcome-res-1', delay: 0 },
      );
    });
  });

  describe('cancel', () => {
    it('no job -> no-op', async () => {
      const queue = makeQueue();
      queue.getJob.mockResolvedValue(null);
      const producer = new OutcomeDefaultProducer(
        queue as never,
        makeConfig() as never,
      );
      await expect(producer.cancel('res-1')).resolves.toBeUndefined();
    });

    it('an existing job is removed', async () => {
      const queue = makeQueue();
      const remove = jest.fn().mockResolvedValue(undefined);
      queue.getJob.mockResolvedValue({ remove });
      const producer = new OutcomeDefaultProducer(
        queue as never,
        makeConfig() as never,
      );
      await producer.cancel('res-1');
      expect(remove).toHaveBeenCalled();
    });

    it('remove() failure is swallowed', async () => {
      const queue = makeQueue();
      queue.getJob.mockResolvedValue({
        remove: jest.fn().mockRejectedValue(new Error('active')),
      });
      const producer = new OutcomeDefaultProducer(
        queue as never,
        makeConfig() as never,
      );
      await expect(producer.cancel('res-1')).resolves.toBeUndefined();
    });
  });
});
