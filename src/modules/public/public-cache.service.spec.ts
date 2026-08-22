import { PublicCacheService } from './public-cache.service';
import { PublicProviderResponse } from './dto/public-provider.response';

function makeResponse(username: string): PublicProviderResponse {
  return {
    username,
    displayName: 'Sara',
    category: 'barber' as never,
    bio: null,
    address: null,
    photos: [],
    services: [],
  ratingAverage: null,
  ratingCount: 0,
  };
}

describe('PublicCacheService', () => {
  it('returns undefined for a username never set', () => {
    const cache = new PublicCacheService();
    expect(cache.get('sara')).toBeUndefined();
  });

  it('returns the stored value before the TTL elapses', () => {
    const cache = new PublicCacheService();
    const value = makeResponse('sara');
    cache.set('sara', value);
    expect(cache.get('sara')).toBe(value);
  });

  it('expires the entry after 60 seconds and removes it from the store', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const cache = new PublicCacheService();
    cache.set('sara', makeResponse('sara'));

    jest.setSystemTime(new Date('2026-01-01T00:01:00.001Z'));

    expect(cache.get('sara')).toBeUndefined();
    // A second read must not resurrect a deleted entry.
    expect(cache.get('sara')).toBeUndefined();

    jest.useRealTimers();
  });

  it('invalidate removes an entry immediately, before its TTL would otherwise expire', () => {
    const cache = new PublicCacheService();
    cache.set('sara', makeResponse('sara'));
    cache.invalidate('sara');
    expect(cache.get('sara')).toBeUndefined();
  });

  it('invalidate on a username with no entry is a harmless no-op', () => {
    const cache = new PublicCacheService();
    expect(() => cache.invalidate('never-set')).not.toThrow();
  });
});
