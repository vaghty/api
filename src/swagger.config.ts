import { DocumentBuilder } from '@nestjs/swagger';

/**
 * The OpenAPI document definition, in one place.
 *
 * Extracted from main.ts so that `scripts/ops/export-openapi.ts` — which
 * generates both frontends' `types.ts` — builds the *same* document the server
 * serves at /api/docs. If the export used its own DocumentBuilder, the
 * generated types could drift from the live contract, which is precisely the
 * failure this whole pipeline exists to prevent.
 */
export function buildSwaggerConfig() {
  return new DocumentBuilder()
    .setTitle('Vaghty API')
    .setDescription('The Vaghty reservation platform API')
    .setVersion('1.0')
    .addBearerAuth()
    .addTag('health', 'Liveness/readiness — unauthenticated, unthrottled')
    .addTag('auth', 'OTP request/verify, refresh, logout')
    .addTag('clients', "A client's own profile and reservation history")
    .addTag(
      'providers',
      'Provider self-service: profile, photos, services, working hours, exceptions, calendar',
    )
    .addTag(
      'public',
      'Unauthenticated vaghty.com/:username surface — profile, availability, quote, next-available',
    )
    .addTag(
      'reservations',
      'The booking lifecycle: hold, confirm, cancel, reschedule, outcome, dispute',
    )
    .addTag(
      'payments',
      'Gateway callback (public) and authenticated payment status lookup',
    )
    .addTag(
      'payouts',
      "A provider's own payout history and the admin's aggregation trio",
    )
    .addTag(
      'admin',
      'Provider approval, dispute resolution, oversight lists, KPI metrics',
    )
    .build();
}
