# Manual QA Checklist — Phase 17 DoD

`docs/roadmap.md` §H requires a manual QA pass covering exactly the things
the automated suite structurally cannot verify on its own: a real payment
gateway, a real SMS carrier, a real mobile browser rendering Persian/RTL,
and a disaster-recovery drill. None of these have been run in the
environment this codebase was built in (no gateway/SMS credentials, no
physical devices, no production backup to restore from) — this document is
the checklist for whoever runs them, mirroring `docs/zarinpal-sandbox.md`'s
own format. Record pass/fail and any deviation for each item before treating
Phase 17 — and therefore v1 — as fully signed off.

## 1. Real Zarinpal sandbox round-trip

Already fully specified in `docs/zarinpal-sandbox.md` — run that checklist
in full (including its §4 unit gotcha and §5 failure-path spot checks). Not
repeated here to avoid the two documents drifting apart; if anything changes
about the payment flow, update that file and this reference stays correct
automatically.

## 2. Real Kavenegar SMS, both languages

1. Obtain a Kavenegar account (or sandbox/test credits) and configure:
   ```
   SMS_PROVIDER=kavenegar
   KAVENEGAR_API_KEY=<real key>
   KAVENEGAR_SENDER=<approved sender line>
   KAVENEGAR_OTP_TEMPLATE=<a template registered in the Kavenegar panel>
   ```
   No code change should be required to flip `SMS_PROVIDER` from `mock` to
   `kavenegar` — the `useFactory` binding in `notifications.module.ts` is
   config-driven, exactly like the payment provider swap.
2. For each of the following templates, trigger it once with a real phone in
   `preferredLang=fa` and once in `preferredLang=en`, and confirm the SMS
   actually arrives, in the right language, with every placeholder filled in
   (no literal `{...}` left in the delivered text):
   - `otp_code` — via `POST /auth/otp/request` (uses Kavenegar's Verify/
     Lookup API, not the regular Send API — confirm it arrives even on a
     number with promotional-SMS blocking enabled, which is the whole reason
     this template exists per `docs/roadmap.md` §13.3).
   - `reservation_confirmed` — complete a real booking end to end (can use
     the mock payment provider for this one; only the SMS leg needs to be
     real).
   - `reservation_cancelled`, `reminder_24h`, `reminder_2h`,
     `no_show_recorded`, `payout_sent`, `provider_approved` — trigger each
     via its normal flow (cancel a booking, wait for/force-fire a reminder
     job, record an outcome, run a payout + mark-paid, approve a provider).
3. Confirm a failed send (e.g. an invalid/unreachable test number) is
   retried by the `sms-notifications` queue and eventually marks the
   `Notification` row `failed` after exhausting attempts — check
   `notifications.status` in the DB, not just that no error surfaced to the
   caller (sends are queued, never synchronous with the triggering request).

## 3. Real mobile browser, real booking

Most clients book from a phone (`docs/uranium.md`'s own stated assumption) —
none of the automated suite drives an actual mobile browser.

1. On an actual phone (not a desktop dev-tools device emulation — real
   touch input, real mobile Safari/Chrome), open a provider's public page
   (`uranium.com/:username` once a frontend exists, or the API responses
   directly if the frontend isn't built yet — confirm at minimum that JSON
   responses render sensibly and the flow is completable via whatever UI
   exists at QA time).
2. Walk the full client journey: browse availability → pick services → hold
   a slot → verify via OTP → pay → see the confirmation. Confirm nothing
   requires a hover state, a keyboard shortcut, or a screen width no phone
   has.
3. Confirm the OTP autofill affordance (if the frontend implements one) or
   at minimum that copy-pasting a code from the SMS app works without
   fighting the input field.

## 4. Persian / RTL rendering

1. Request several endpoints with `Accept-Language: fa` (or `?lang=fa`) and
   read the actual `error.message` / SMS body text with a native Persian
   reader, not just `locale-parity.spec.ts`'s automated key/placeholder
   check (that test proves the *shape* matches between languages; it cannot
   judge whether the Persian is natural, correctly punctuated, or means the
   right thing).
2. If/when a frontend exists: confirm the page actually renders
   right-to-left for Farsi (text alignment, icon mirroring where
   appropriate, form field order) across at least two real browsers used in
   Iran in practice (commonly Chrome and Safari on iOS).
3. Confirm Persian digits (۰-۹) entered into any phone-number field are
   normalized correctly — `normalizeIranPhone()` handles this
   (`phone.util.spec.ts` covers it in isolation); this step confirms the
   whole request path, not just the pure function.

## 5. Restore-from-backup drill

Not yet exercised — there is no production backup to restore from, and no
backup automation has been configured in this environment (Postgres nightly
`pg_dump`, Redis AOF persistence — both are Phase 18 runbook items, tracked
in `docs/runbook.md` once written). Outline for whoever sets this up:

1. Take a `pg_dump` of a running instance with real (or realistic seeded)
   data — at least one provider, one client, one completed reservation with
   a payment and a payout.
2. Provision a fresh Postgres instance (or wipe/recreate the existing dev
   one) and restore the dump.
3. Run `yarn migration:run` and confirm it reports "no pending migrations"
   rather than trying to re-apply anything already present in the dump.
4. Boot the app against the restored database and confirm:
   - `GET /api/v1/health/ready` reports the DB as reachable.
   - The seeded provider's public page still resolves correctly.
   - The seeded reservation/payment/payout data reads back identically
     (spot-check a few rows against what was dumped).
5. Separately, confirm Redis's AOF persistence survives a `redis-server`
   restart with in-flight BullMQ delayed jobs (schedule a reminder or
   hold-expiry job with a several-minute delay, restart the Redis
   container, confirm the job still fires at its original scheduled time
   rather than being silently lost).

Record the wall-clock time each step took — this is also the number that
matters for an actual incident, not just whether the drill "worked."
