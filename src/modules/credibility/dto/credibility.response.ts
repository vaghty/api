import { ApiProperty } from '@nestjs/swagger';
import { CredibilityTier } from '../../../common/enums';

/**
 * GET /clients/me/credibility — a client's own reliability record.
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 *
 * Everything in here already existed: the tier and the floor sit in
 * `client_credibility`, and the counts behind them are recomputed from
 * reservation history on every terminal outcome. All of it was readable by
 * an admin (`GET /admin/clients/:id/credibility`). None of it was readable by
 * the person it describes and charges.
 *
 * That asymmetry is the problem, not a missing endpoint. `credibility.
 * calculator.ts` opens by arguing the escalation is "deliberately blunt and
 * explainable" so that "a client can be told exactly why their deposit went
 * up, which a score they cannot see could never do" — and then the product
 * had no way to tell them. A raised price with no stated cause is
 * indistinguishable from the platform overcharging, and it is the kind of
 * thing people do not ask about, they just leave.
 *
 * ── restoresAt IS THE HALF THAT MATTERS ───────────────────────────────────
 *
 * A penalty with no end is a punishment; a penalty with a date is a rule.
 * The window is rolling, so the strike genuinely does expire on its own, and
 * saying when converts the whole feature from something done TO the client
 * into something they can wait out or work off. It is also the honest
 * rendering of what the nightly sweep already does.
 *
 * ── WHAT IS DELIBERATELY NOT HERE ─────────────────────────────────────────
 *
 * No per-reservation strike list, and no provider names. Which salon someone
 * stood up is that salon's business and this client's, and re-serving it here
 * would put a durable, portable record of "who you did this to" behind a
 * token that lives in a browser. The counts carry everything the client needs
 * to check the platform's arithmetic against their own memory.
 */
export class CredibilityResponse {
  @ApiProperty({
    enum: CredibilityTier,
    description:
      'The tier this client is in platform-wide. `new` and `good` carry no ' +
      'penalty; `watch` is a warning with no financial effect; `restricted` ' +
      'means a 100% deposit floor everywhere; `suspended` means the account ' +
      'cannot book until a human reviews it.',
  })
  tier: CredibilityTier;

  @ApiProperty({
    example: 0,
    description:
      'The personal deposit floor this tier earns, in basis points. Zero for ' +
      'most clients, and zero is the normal state — the service and platform ' +
      'floors still apply on top of it either way.',
  })
  minDepositBp: number;

  @ApiProperty({
    example: 0,
    description: 'No-shows inside the rolling window.',
  })
  noShowCount: number;

  @ApiProperty({
    example: 0,
    description:
      'Cancellations late enough to have cost the provider money. Tracked ' +
      'separately from no-shows because it is a weaker signal and does not ' +
      'by itself raise the floor.',
  })
  lateCancelCount: number;

  @ApiProperty({
    example: 3,
    description: 'Visits completed inside the window.',
  })
  completedCount: number;

  @ApiProperty({
    example: 90,
    description:
      'How long a strike counts against this client, in days. Returned rather ' +
      'than hard-coded in the app because it is an admin-editable platform ' +
      'setting, and a UI that states the wrong number is worse than one that ' +
      'states none.',
  })
  windowDays: number;

  @ApiProperty({
    example: 2,
    description:
      'How many no-shows inside the window it takes to reach the 100% floor. ' +
      'Also admin-editable, and what lets the app say "one more" precisely ' +
      'instead of vaguely.',
  })
  strikesToMaxFloor: number;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description:
      'When the OLDEST strike still counting leaves the window — the moment ' +
      'this record improves on its own, with no further action. Null when ' +
      'there is nothing to age out, which is the ordinary case.',
  })
  restoresAt: string | null;
}
