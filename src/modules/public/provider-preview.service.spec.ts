import { ConfigService } from '@nestjs/config';
import { ProviderPreviewService } from './provider-preview.service';
import { PublicService } from './public.service';

function make(profile: unknown) {
  const publicService = {
    getProfile: jest.fn().mockResolvedValue(profile),
  } as unknown as PublicService;
  const config = {
    get: jest.fn().mockReturnValue('https://vaghty.com'),
  } as unknown as ConfigService;
  return new ProviderPreviewService(publicService, config);
}

const BASE = {
  displayName: 'آرایشگاه سارا',
  bio: 'کوتاهی و رنگ مو',
  address: 'تهران',
  category: 'barber',
  photos: [
    { url: 'https://cdn.vaghty.com/b.jpg', sortOrder: 1 },
    { url: 'https://cdn.vaghty.com/a.jpg', sortOrder: 0 },
  ],
  services: [],
};

describe('ProviderPreviewService', () => {
  it('renders the provider name into the title and og:title', async () => {
    const html = await make(BASE).renderProfile('sara');
    expect(html).toContain('<title>آرایشگاه سارا — رزرو نوبت | وقتی</title>');
    expect(html).toContain(
      '<meta property="og:title" content="آرایشگاه سارا — رزرو نوبت | وقتی">',
    );
  });

  it('uses the cover photo — sortOrder 0, not array order', async () => {
    // The repository sorts, but this service must not depend on that: a
    // preview showing the wrong photo is the whole feature failing quietly.
    const html = await make(BASE).renderProfile('sara');
    expect(html).toContain(
      '<meta property="og:image" content="https://cdn.vaghty.com/a.jpg">',
    );
    expect(html).not.toContain('b.jpg');
  });

  it('asks for a wide card only when there is an image', async () => {
    const withPhoto = await make(BASE).renderProfile('sara');
    expect(withPhoto).toContain('content="summary_large_image"');

    const without = await make({ ...BASE, photos: [] }).renderProfile('sara');
    expect(without).toContain('content="summary"');
    expect(without).not.toContain('og:image');
  });

  it('falls back to generated copy when the provider has no bio', async () => {
    const html = await make({ ...BASE, bio: null }).renderProfile('sara');
    expect(html).toContain('رزرو آنلاین نوبت از آرایشگاه سارا');
  });

  it('escapes quotes so a bio cannot break out of the attribute', async () => {
    const html = await make({
      ...BASE,
      bio: 'بهترین "سالن" <script>alert(1)</script>',
    }).renderProfile('sara');

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&quot;');
    expect(html).toContain('&lt;script&gt;');
  });

  it('truncates a long bio rather than emitting an unbounded attribute', async () => {
    const html = await make({ ...BASE, bio: 'ا'.repeat(500) }).renderProfile('sara');
    const match = /<meta name="description" content="([^"]*)">/.exec(html);
    expect(match).not.toBeNull();
    expect(match![1].length).toBeLessThanOrEqual(200);
    expect(match![1].endsWith('…')).toBe(true);
  });

  it('builds canonical and og:url from the configured app origin', async () => {
    const html = await make(BASE).renderProfile('sara');
    expect(html).toContain('<link rel="canonical" href="https://vaghty.com/sara">');
    expect(html).toContain(
      '<meta property="og:url" content="https://vaghty.com/sara">',
    );
  });

  it('sends a real human on to the SPA', async () => {
    const html = await make(BASE).renderProfile('sara');
    expect(html).toContain('http-equiv="refresh"');
    expect(html).toContain('https://vaghty.com/sara');
  });

  it('declares Persian and RTL, so a crawler renders the name correctly', async () => {
    const html = await make(BASE).renderProfile('sara');
    expect(html).toContain('<html lang="fa" dir="rtl">');
    expect(html).toContain('<meta property="og:locale" content="fa_IR">');
  });
});
