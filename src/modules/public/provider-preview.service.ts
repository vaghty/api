import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PublicService } from './public.service';
import { PublicProviderResponse } from './dto/public-provider.response';

/**
 * The link-unfurl preview for `vaghty.com/{username}`.
 *
 * WHY THIS EXISTS
 * ---------------
 * The clients app is a client-rendered SPA. Telegram, WhatsApp and most
 * link-preview crawlers fetch the HTML and never execute JavaScript, so the
 * per-route <meta> tags the app writes at runtime are invisible to them —
 * every provider link unfurls with the same generic site description.
 *
 * That is not a cosmetic problem for this product. The entire distribution
 * model is a barber pasting their link into an Instagram bio or a WhatsApp
 * message; the preview IS the shopfront. final-product §5 names it as
 * critical rather than nice-to-have.
 *
 * So nginx routes crawler user-agents for `/{username}` here, and this returns
 * a tiny, complete HTML document with real Open Graph tags. Humans never see
 * it — their requests fall through to the SPA shell as before.
 *
 * WHY HTML FROM AN API
 * --------------------
 * The alternative is a prerender service or SSR for one route, both of which
 * are a new deployable. This reuses `PublicService.getProfile` — including its
 * cache — and adds one handler. The document is deliberately minimal: it is
 * read by a scraper, not a browser, and it carries a redirect for the case
 * where a real person somehow lands on it.
 */
@Injectable()
export class ProviderPreviewService {
  constructor(
    private readonly publicService: PublicService,
    private readonly config: ConfigService,
  ) {}

  async renderProfile(username: string): Promise<string> {
    const profile = await this.publicService.getProfile(username);
    const origin = this.config.get<string>('frontend.appOrigin') ?? '';
    const url = `${origin}/${encodeURIComponent(username)}`;
    return this.document(profile, url);
  }

  /**
   * Escapes text for an HTML attribute.
   *
   * Every value below is provider-supplied (display name, bio, address), so
   * this is load-bearing rather than defensive: an unescaped quote in a bio
   * would break out of the `content="…"` attribute. Both quote forms are
   * escaped because attribute quoting style is a local decision and this
   * function should not depend on it.
   */
  private esc(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Preview descriptions are truncated, not wrapped — crawlers cut at ~200. */
  private clamp(value: string, max = 200): string {
    const flat = value.replace(/\s+/g, ' ').trim();
    return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
  }

  private document(profile: PublicProviderResponse, url: string): string {
    const title = `${profile.displayName} — رزرو نوبت | وقتی`;
    const description = this.clamp(
      profile.bio?.trim() ||
        `رزرو آنلاین نوبت از ${profile.displayName} — تقویم زنده، پرداخت آنلاین، بدون تماس تلفنی.`,
    );

    // Index 0 is the cover photo — the same one the hero renders, and the
    // picture a client actually chooses on.
    const cover = [...profile.photos].sort(
      (a, b) => a.sortOrder - b.sortOrder,
    )[0];

    const tags = [
      `<meta property="og:type" content="profile">`,
      `<meta property="og:site_name" content="وقتی">`,
      `<meta property="og:locale" content="fa_IR">`,
      `<meta property="og:title" content="${this.esc(title)}">`,
      `<meta property="og:description" content="${this.esc(description)}">`,
      `<meta property="og:url" content="${this.esc(url)}">`,
      `<meta name="description" content="${this.esc(description)}">`,
      `<link rel="canonical" href="${this.esc(url)}">`,
    ];

    if (cover) {
      tags.push(
        `<meta property="og:image" content="${this.esc(cover.url)}">`,
        `<meta property="og:image:alt" content="${this.esc(profile.displayName)}">`,
        `<meta name="twitter:card" content="summary_large_image">`,
        `<meta name="twitter:image" content="${this.esc(cover.url)}">`,
      );
    } else {
      tags.push(`<meta name="twitter:card" content="summary">`);
    }

    tags.push(
      `<meta name="twitter:title" content="${this.esc(title)}">`,
      `<meta name="twitter:description" content="${this.esc(description)}">`,
    );

    // The refresh is for the rare human who reaches this document — a crawler
    // ignores it, and it is a meta refresh rather than a 302 because the
    // response must stay a 200 with a readable body for the scraper.
    return [
      '<!doctype html>',
      '<html lang="fa" dir="rtl">',
      '<head>',
      '<meta charset="utf-8">',
      `<title>${this.esc(title)}</title>`,
      ...tags,
      `<meta http-equiv="refresh" content="0; url=${this.esc(url)}">`,
      '</head>',
      '<body>',
      `<h1>${this.esc(profile.displayName)}</h1>`,
      `<p>${this.esc(description)}</p>`,
      `<p><a href="${this.esc(url)}">رزرو نوبت</a></p>`,
      '</body>',
      '</html>',
      '',
    ].join('\n');
  }
}
