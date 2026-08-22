import { ReviewsService } from './reviews.service';
import { ReviewRepository } from './repositories/review.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { PublicCacheService } from '../public/public-cache.service';
import { ReservationStatus } from '../../common/enums';

function makeService(overrides: {
  reservation?: unknown;
  existingReview?: unknown;
} = {}) {
  const reviews = {
    findByReservation: jest
      .fn()
      .mockResolvedValue(overrides.existingReview ?? null),
    insert: jest.fn().mockImplementation((data: Record<string, unknown>) =>
      Promise.resolve({
        id: 'rev-1',
        createdAt: new Date('2026-08-22T00:00:00Z'),
        hiddenAt: null,
        ...data,
      }),
    ),
  };
  const reservations = {
    findById: jest
      .fn()
      .mockResolvedValue(
        'reservation' in overrides ? overrides.reservation : COMPLETED,
      ),
  };
  const providers = {
    findById: jest.fn().mockResolvedValue({ username: 'sara' }),
  };
  const publicCache = { invalidate: jest.fn() };
  const service = new ReviewsService(
    reviews as unknown as ReviewRepository,
    reservations as unknown as ReservationRepository,
    providers as unknown as ProviderRepository,
    publicCache as unknown as PublicCacheService,
  );
  return { service, reviews, reservations, providers, publicCache };
}

const COMPLETED = {
  id: 'res-1',
  clientId: 'client-1',
  providerId: 'provider-1',
  status: ReservationStatus.COMPLETED,
};

describe('ReviewsService.create', () => {
  it('records a rating for a completed visit', async () => {
    const { service, reviews } = makeService();

    const result = await service.create('client-1', 'res-1', { rating: 5 });

    expect(result.rating).toBe(5);
    expect(reviews.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: 'res-1',
        clientId: 'client-1',
        providerId: 'provider-1',
        rating: 5,
      }),
    );
  });

  it('denormalises the provider off the reservation, not from the caller', async () => {
    // The client never names the provider — it comes from the booking, so a
    // review cannot be attached to someone the client never visited.
    const { service, reviews } = makeService();
    await service.create('client-1', 'res-1', { rating: 4 });
    expect(reviews.insert.mock.calls[0][0].providerId).toBe('provider-1');
  });

  it('refuses a reservation belonging to someone else', async () => {
    const { service, reviews } = makeService();
    await expect(
      service.create('someone-else', 'res-1', { rating: 5 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_NOT_OWNER' });
    expect(reviews.insert).not.toHaveBeenCalled();
  });

  it('refuses a booking that never happened', async () => {
    for (const status of [
      ReservationStatus.CONFIRMED,
      ReservationStatus.CANCELLED_CLIENT,
      ReservationStatus.NO_SHOW_CLIENT,
      ReservationStatus.HELD,
    ]) {
      const { service } = makeService({
        reservation: { ...COMPLETED, status },
      });
      await expect(
        service.create('client-1', 'res-1', { rating: 5 }),
      ).rejects.toMatchObject({ code: 'REVIEW_NOT_ALLOWED' });
    }
  });

  it('refuses a second review of the same visit', async () => {
    const { service, reviews } = makeService({
      existingReview: { id: 'rev-existing' },
    });
    await expect(
      service.create('client-1', 'res-1', { rating: 5 }),
    ).rejects.toMatchObject({ code: 'REVIEW_ALREADY_EXISTS' });
    expect(reviews.insert).not.toHaveBeenCalled();
  });

  it('404s on an unknown reservation', async () => {
    const { service } = makeService({ reservation: null });
    await expect(
      service.create('client-1', 'nope', { rating: 5 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('clears the cached public profile, so the new rating shows immediately', async () => {
    // The profile carries ratingAverage/ratingCount and is cached for 60s.
    // Without this the reviewer does not see their own review on the page they
    // just came from, which reads as the submission having failed.
    const { service, publicCache } = makeService();
    await service.create('client-1', 'res-1', { rating: 5 });
    expect(publicCache.invalidate).toHaveBeenCalledWith('sara');
  });

  it('still returns the review when the cache clear fails', async () => {
    // The review is already committed; a cache that could not be cleared is a
    // stale number for under a minute, not a reason to fail the request.
    const { service, providers } = makeService();
    providers.findById.mockRejectedValue(new Error('redis is having a day'));
    await expect(
      service.create('client-1', 'res-1', { rating: 5 }),
    ).resolves.toMatchObject({ rating: 5 });
  });

  it('stores a blank comment as null, so "has a comment" stays an honest filter', async () => {
    const { service, reviews } = makeService();
    await service.create('client-1', 'res-1', { rating: 5, comment: '   ' });
    expect(reviews.insert.mock.calls[0][0].comment).toBeNull();
  });

  it('trims a real comment', async () => {
    const { service, reviews } = makeService();
    await service.create('client-1', 'res-1', {
      rating: 5,
      comment: '  عالی بود  ',
    });
    expect(reviews.insert.mock.calls[0][0].comment).toBe('عالی بود');
  });
});

describe('ReviewsService.statusFor', () => {
  it('offers the prompt on a completed, unreviewed visit', async () => {
    const { service } = makeService();
    await expect(service.statusFor('client-1', 'res-1')).resolves.toEqual({
      canReview: true,
      existing: null,
    });
  });

  it('withholds it once reviewed, and returns what was said', async () => {
    const { service } = makeService({
      existingReview: {
        id: 'rev-1',
        rating: 4,
        comment: 'خوب بود',
        createdAt: new Date(),
      },
    });
    const result = await service.statusFor('client-1', 'res-1');
    expect(result.canReview).toBe(false);
    expect(result.existing?.rating).toBe(4);
  });

  it('tells a stranger nothing', async () => {
    const { service } = makeService();
    await expect(service.statusFor('someone-else', 'res-1')).resolves.toEqual({
      canReview: false,
      existing: null,
    });
  });
});
