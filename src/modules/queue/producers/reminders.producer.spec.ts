import { RemindersProducer } from './reminders.producer';

function makeQueue() {
  return { add: jest.fn(), getJob: jest.fn() };
}

describe('RemindersProducer', () => {
  describe('scheduleBoth', () => {
    it('schedules both T-24h and T-2h when the booking is far enough out', async () => {
      const queue = makeQueue();
      const producer = new RemindersProducer(queue as never);
      const now = new Date('2026-08-01T00:00:00Z');
      const startTime = new Date('2026-08-10T09:00:00Z'); // 9 days out

      await producer.scheduleBoth('res-1', startTime, now);

      expect(queue.add).toHaveBeenCalledTimes(2);
      expect(queue.add).toHaveBeenCalledWith(
        'send-reminder',
        { reservationId: 'res-1', kind: 't24' },
        {
          jobId: 'rem-res-1-t24',
          delay: startTime.getTime() - 24 * 60 * 60_000 - now.getTime(),
        },
      );
      expect(queue.add).toHaveBeenCalledWith(
        'send-reminder',
        { reservationId: 'res-1', kind: 't2' },
        {
          jobId: 'rem-res-1-t2',
          delay: startTime.getTime() - 2 * 60 * 60_000 - now.getTime(),
        },
      );
    });

    it('a booking made less than 24h out only gets the T-2h reminder', async () => {
      const queue = makeQueue();
      const producer = new RemindersProducer(queue as never);
      const now = new Date('2026-08-10T00:00:00Z');
      const startTime = new Date('2026-08-10T12:00:00Z'); // 12h out: no valid T-24h moment

      await producer.scheduleBoth('res-1', startTime, now);

      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledWith(
        'send-reminder',
        { reservationId: 'res-1', kind: 't2' },
        expect.objectContaining({ jobId: 'rem-res-1-t2' }),
      );
    });

    it('a booking made less than 2h out gets NEITHER reminder', async () => {
      const queue = makeQueue();
      const producer = new RemindersProducer(queue as never);
      const now = new Date('2026-08-10T10:30:00Z');
      const startTime = new Date('2026-08-10T12:00:00Z'); // 90 min out

      await producer.scheduleBoth('res-1', startTime, now);

      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('cancelBoth', () => {
    it('removes both jobs when they exist', async () => {
      const queue = makeQueue();
      const removeT24 = jest.fn().mockResolvedValue(undefined);
      const removeT2 = jest.fn().mockResolvedValue(undefined);
      queue.getJob.mockImplementation((jobId: string) =>
        Promise.resolve(
          jobId.endsWith('t24') ? { remove: removeT24 } : { remove: removeT2 },
        ),
      );
      const producer = new RemindersProducer(queue as never);

      await producer.cancelBoth('res-1');

      expect(removeT24).toHaveBeenCalled();
      expect(removeT2).toHaveBeenCalled();
    });

    it('tolerates a job that was never scheduled (infeasible reminder) — no-op for that kind', async () => {
      const queue = makeQueue();
      queue.getJob.mockResolvedValue(null);
      const producer = new RemindersProducer(queue as never);
      await expect(producer.cancelBoth('res-1')).resolves.toBeUndefined();
    });

    it('a remove() failure for one kind is swallowed and does not block the other', async () => {
      const queue = makeQueue();
      const removeT2 = jest.fn().mockResolvedValue(undefined);
      queue.getJob.mockImplementation((jobId: string) =>
        Promise.resolve(
          jobId.endsWith('t24')
            ? {
                remove: jest
                  .fn()
                  .mockRejectedValue(new Error('already active')),
              }
            : { remove: removeT2 },
        ),
      );
      const producer = new RemindersProducer(queue as never);

      await expect(producer.cancelBoth('res-1')).resolves.toBeUndefined();
      expect(removeT2).toHaveBeenCalled();
    });
  });
});
