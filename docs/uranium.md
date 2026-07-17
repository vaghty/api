> **Superseded.** This is the internal "Uranium" spec (v2.0) referenced in
> `docs/final-product.md`'s opening line as one of the documents that final
> product doc consolidates and supersedes. Kept as-is, filename and brand
> references included, as a frozen historical record of the pre-pivot plan
> (percentage/subscription revenue model, "Uranium" brand, no escrow/wallet)
> — **do not treat anything below as current**. For the live spec, brand, and
> revenue model, read `docs/final-product.md`. Cross-references elsewhere in
> this codebase's comments (`docs/uranium.md §N`) point here deliberately, to
> this historical document, not to a renamed file.

# Uranium — Reservation Platform: Spec & Roadmap (v1)

**One-liner:** Uranium gives independent service professionals (barbers, tattoo artists, makeup artists, and similar appointment-based providers) a public booking page — `uranium.com/username` — with a live hour-by-hour calendar, upfront payment, and a no-show-proof revenue guarantee, monetized through a provider subscription.

This restates what you described, fills in the gaps that weren't specified (a few of them foundational), and splits the ideas into what should actually ship in v1 versus what can wait. The goal is a small, shippable, fully-testable v1 — not a bigger version of the idea.

**Contents:** [Roles](#1-roles) · [Core Entities](#2-core-entities) · [Provider Availability](#3-the-piece-that-was-missing-provider-availability) · [End-to-End Flow](#4-end-to-end-flow-enhanced) · [Business Rules](#5-business-rules--made-explicit) · [No-Show Fraud Gap](#6-trust--fraud-the-gap-in-the-no-show-rule) · [Iran-Specific Notes](#7-regional-considerations-iran) · [What Competitors Do](#8-what-existing-booking-platforms-already-do) · [MVP Scope](#9-mvp-scope) · [Architecture](#10-suggested-architecture) · [Testing Plan](#11-testing-plan-for-a-complete-e2e-tested-v1) · [Security](#12-security-checklist) · [Go-to-Market](#13-go-to-market-notes) · [Open Decisions](#14-open-decisions)

---

## 1. Roles

- **Client** — books and pays for a visit. No account beyond a verified phone number.
- **Provider** — barber/artist/professional with a profile, services, and a calendar.
- **Admin** — you, at launch. Approves providers, resolves disputes, triggers payouts.

---

## 2. Core Entities

| Entity       | Key fields                                                                                       | Notes                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Client       | id, phone (verified), name (optional), created_at                                                | Passwordless — OTP is the entire auth system, no password reset flow to build                                      |
| Provider     | id, username slug, category, bio, photos[], address, phone, status, subscription_status          | `status`: pending → approved → suspended gates public visibility                                                   |
| Service      | id, provider_id, name, duration_min, price, active                                               | Simple CRUD, owned by the provider                                                                                 |
| WorkingHours | provider_id, day_of_week, start_time, end_time, is_closed                                        | Recurring weekly template                                                                                          |
| Exception    | provider_id, date, start_time?, end_time?, type                                                  | One-off override: day off, holiday, custom block — overrides WorkingHours                                          |
| Reservation  | id, provider_id, client_id, service_ids[], start_time, end_time, total_price, status, created_at | `status`: held → confirmed → completed / no_show_client / no_show_provider / cancelled_client / cancelled_provider |
| Payment      | id, reservation_id, amount, gateway, gateway_ref, status, verified_at                            | Only ever confirmed via server-to-server verification, never a browser redirect                                    |
| Payout       | id, provider_id, period_start, period_end, total_amount, status, paid_at                         | Batched, on whatever cadence you settle on                                                                         |
| Notification | id, recipient_type, recipient_id, channel, template, sent_at                                     | SMS-first for v1                                                                                                   |

---

## 3. The Piece That Was Missing: Provider Availability

Before anything can be "free" or "busy," the provider needs to define working hours somewhere. This wasn't in your description, and everything else — the calendar, the "jump to next free slot" button, the whole booking flow — sits on top of it.

- **Weekly template**: per day of week, an open/close time or "closed."
- **Exceptions**: one-off overrides for a specific date — holiday, personal appointment, half-day — that override the template for just that day.
- **Buffer time** (cheap, worth including): N minutes automatically blocked after every reservation for cleanup/reset. Prevents back-to-back bookings with zero breathing room between clients.
- **Free slot = weekly template − exceptions − existing reservations − buffer.**

Two more things that are cheap to build now and expensive to retrofit later:

- **Minimum lead time** before a booking can start (e.g., nothing bookable in the next 30–60 min, so a provider isn't blindsided by a booking starting immediately).
- **Maximum booking horizon** (e.g., 30–60 days out), so speculative far-future bookings don't sit around going stale.

---

## 4. End-to-End Flow (enhanced)

1. Provider signs up (phone OTP), completes their profile: name, category, bio, address, photos/portfolio, phone.
2. Provider defines services (name, duration, price) and working hours + exceptions.
3. **Admin reviews and approves the provider before the profile goes public.** Quality gate against spam/fake profiles — fine to do by hand at your current scale.
4. Client opens `uranium.com/username`, sees the calendar for the current day, hour by hour. Next/previous day buttons, plus a "jump to next free slot" button — useful for every provider, not just busy ones, so there's no reason to special-case it.
5. Client selects one or more services; durations and prices are summed.
6. Client picks a start time that fits the combined duration, today or a future day within the booking window.
7. **The slot goes on hold for ~10 minutes** while checkout completes, so two people can't both be paying for the same slot at once. Auto-released if payment doesn't finish in time.
8. Client verifies their phone number (OTP) if not already verified.
9. Client pays the full calculated price through the payment gateway.
10. **Payment is verified server-to-server with the gateway** before the reservation is confirmed — never trust the browser redirect alone (see Security Checklist).
11. On confirmed payment: the reservation locks, the provider gets an SMS with the time and the client's number, the client gets the provider's number.
12. Reminder SMS ahead of the visit (e.g., 24h and 2–3h before).
13. Client can cancel or reschedule up to 2–3h before start; inside that window, changes are blocked in the UI (see Open Decisions for what "blocked" means for refunds).
14. Provider can cancel anytime; client is notified immediately and can rebook another slot at no extra charge.
15. **After the appointment time passes, the provider confirms the outcome** (dashboard or SMS reply): completed, or client no-show. See section 6 for why this can't be a pure honor system.
16. Confirmed, completed reservations accumulate; provider gets paid out on the agreed cadence.

---

## 5. Business Rules — Made Explicit

| Area                     | Rule as described                  | What needs to be explicit                                                     |
| ------------------------ | ---------------------------------- | ----------------------------------------------------------------------------- |
| Slot hold                | Not specified                      | Hold ~10 min during checkout, auto-release if unpaid                          |
| Double-booking           | Once paid, locked                  | Enforce at the database level, not just application logic (see Architecture)  |
| Client cancel/reschedule | Allowed up to 2–3h before          | What happens _inside_ the window — see Open Decisions #2                      |
| Provider cancel          | Anytime, client notified + rebooks | Worth logging a per-provider cancellation rate for your own visibility        |
| Client no-show           | Provider keeps 100%                | Needs a recording/dispute mechanism — see section 6                           |
| Provider no-show         | Client rebooks free, already paid  | Simple client self-report is fine for v1                                      |
| Payout timing            | End of month                       | Consider a shorter cadence — see Open Decisions #3                            |
| Take rate                | Subscription only (implied)        | Gateway processing fees still apply per transaction — decide who absorbs them |
| Advance booking          | Not specified                      | Recommend a min lead time (~30–60 min) and a max horizon (~30–60 days)        |

---

## 6. Trust & Fraud: The Gap in the No-Show Rule

The rule itself — client no-show, provider keeps 100% — is good and standard. But as written, nothing stops a bad-faith provider from marking every client a "no-show" and pocketing money for visits they never actually performed. At your current scale, with you personally reviewing new providers, this is low-risk — but it's worth building the seam in now rather than retrofitting it after your first real dispute.

- Require the provider to confirm the outcome within a set window after the slot ends (24–48h); default to "completed" if they never respond, rather than silently trusting an unmarked reservation either way.
- Let the client dispute a "no-show" mark from their side — this just creates a flagged case for manual review, doesn't need automation yet.
- Track no-show rate per provider. A rate well above their peers' is a signal worth a manual look, not proof of anything on its own.
- The reverse case (client falsely claims the provider no-showed) is lower risk, since the client only gets a free rebooking, not a payout — self-report is fine for v1.

---

## 7. Regional Considerations (Iran)

**Payment gateways.** <cite index="5-1">Iran's online payment infrastructure runs on the domestic Shetab interbank network, since international sanctions block Visa, Mastercard, PayPal, and processors like Stripe</cite>. Zarinpal is the most established local option and has an official open-source Node/TypeScript SDK, which drops straight into a NestJS stack; IDPay and Zibal are common alternatives with similar REST APIs. None of the three appear to offer a Stripe-Connect-style "marketplace" product that automatically splits one payment between your account and the provider's — which actually simplifies v1: collect the full payment into Uranium's own merchant account through any one of them, and treat provider payouts as a separate, later step (batched bank transfer), rather than chasing split-payment tooling that doesn't cleanly exist in this market yet.

One unit gotcha worth a dedicated test: Zarinpal's own integrations distinguish between Iranian Rial (IRR) and Iranian Toman (TMN), and different gateway modes expect different units. Getting this wrong is a silent 10x pricing bug — confirm, and test explicitly, which unit whichever API version you integrate actually expects.

**Holding client money.** More generally — not Iran-specific — collecting funds from clients and holding them before paying providers is treated as a regulated activity (money transmission / e-money) in most jurisdictions, which is normally why a licensed payment facilitator sits between the platform and the money rather than the platform itself. I can't confirm Iran's exact current requirements here, and I'm not a lawyer — worth a real conversation with a local accountant or lawyer before you're holding meaningful volume, ideally before your first payout cycle rather than after.

**Business registration.** Standard merchant onboarding with these gateways typically expects a registered business and an Enamad e-commerce trust seal. Confirm current requirements directly with whichever gateway you pick — this is exactly the kind of thing that changes without much notice.

**OTP/SMS.** Kavenegar, Melipayamak, SMS.ir, and IPPanel are the standard Iranian providers for this, and it's a well-solved problem — there's already at least one open-source TypeScript package abstracting across several of them, which could save you the provider-specific glue code. Rate-limit OTP requests per phone number and per IP so the endpoint can't be used to spam people or run up your SMS bill.

**Language.** Persian + RTL layout belongs in v1, not as a later add-on.

**Analytics.** Worth considering a domestic or self-hosted option (e.g., Matomo) alongside or instead of Google Analytics, given occasional reliability issues with some Google services from inside Iran.

---

## 8. What Existing Booking Platforms Already Do

I didn't find one clearly dominant Iran-specific barber-booking competitor in search — worth a quick manual check yourself on Cafe Bazaar and Persian search/Instagram, since local competition doesn't always surface well in English results. But the global category (Booksy, Fresha, Squire, theCut, Setmore, Vagaro) is mature, and a few of their standard features are directly relevant to your three verticals:

- **Reference photos on booking** — a client attaches a photo of the haircut/tattoo/makeup look they want. Cheap to add, disproportionately useful for tattoo and makeup specifically.
- **Configurable lead time and cancellation window** — confirms the min-lead-time / cancel-window idea above is expected functionality in this category, not scope creep.
- **Portfolio-first profiles** — for tattoo and makeup artists, the photo gallery is often the entire reason a client picks one provider over another. Worth more visual prominence than a single bio photo.
- **Booking pages designed to drop straight into an Instagram bio** — almost certainly how your providers already market themselves. Make sure the public profile page renders a good link preview (photo, name, one-line pitch) when pasted into Instagram, WhatsApp, or Telegram.
- Some competitors blend subscription with a small take-rate specifically on marketplace-discovered clients (free for a provider's own repeat clients, a fee only on new clients found through the platform itself). Worth keeping in your back pocket if pure subscription doesn't cover payment-processing costs later — not something to build now.

---

## 9. MVP Scope

This is the actual answer to "keep it small."

### V1 — ships, fully tested, launch-blocking

- Provider signup, OTP auth, admin approval gate
- Provider profile: bio, category, photos, address, phone
- Services CRUD (name, duration, price)
- Weekly working hours + one-off exceptions
- Public profile page: day view, next/prev day, jump-to-next-free
- Client OTP verification
- Multi-service selection → duration/price sum
- Slot hold during checkout
- Payment via one Iranian gateway, server-side verified
- Contact exchange after payment
- Cancel/reschedule rules + notifications
- No-show recording (both directions) with a basic dispute flag
- Manual/batched payout
- SMS notifications: confirmation, cancellation, reminder
- Persian + RTL
- Minimal admin panel (approve providers, view reservations/payments, resolve disputes, trigger payouts)

### V1.1 — fast follow, not launch-blocking

- Reviews/ratings after a completed visit
- Reference-photo attachment on booking
- Buffer time between bookings (cheap — pull into V1 if timeline allows)
- In-app/dashboard notification center
- Waitlist for fully-booked days
- Provider analytics (visits, revenue, no-show rate over time)
- Schema.org structured data for local search
- Subscription tiering (multiple plans)

### V2+ — real ideas, deliberately later

- Multi-staff businesses (one page, several barbers/calendars)
- In-app discovery/search directory
- Native mobile apps + push notifications
- Doctor/medical vertical (distinct privacy and liability requirements — deliberately excluded from v1)
- Recurring bookings for repeat clients
- Faster/on-demand payouts
- Multi-location providers
- In-app CRM / client notes for providers
- Advanced fraud/no-show risk scoring

---

## 10. Suggested Architecture

Leans on what you already use rather than introducing anything new.

- **Backend**: NestJS, Postgres, Redis, BullMQ for scheduled jobs (reminders, payout batches, hold expiry).
- **Preventing double-booking, in two layers:**
  - _Ephemeral hold_: a Redis key with a TTL (e.g. `SET slot:{provider}:{start} NX EX 600`) during the checkout window, before any money has moved.
  - _Committed reservation_: a Postgres exclusion constraint so the database itself refuses two overlapping confirmed reservations for the same provider, independent of application code:

```sql
-- prerequisite: CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE reservations
  ADD CONSTRAINT no_overlapping_reservations
  EXCLUDE USING gist (
    provider_id WITH =,
    tstzrange(start_time, end_time) WITH &&
  )
  WHERE (status IN ('confirmed', 'held'));
```

This is probably the single highest-value technical addition here — double-booking is the bug that kills trust in a reservation product fastest, and it's exactly the kind of race condition that "check before insert" doesn't reliably prevent under real concurrent load.

- **Public profile pages**: server-render these specifically (Next.js, Nuxt, SvelteKit, or your SPA framework's SSR mode), even if the booking/dashboard app stays a pure client-rendered SPA. Two reasons: search visibility ("getting found," in your words) and rich link previews when a provider shares their page on Instagram. A pure client-rendered SPA can work against you on both.
- **Notifications**: SMS as the primary channel for v1 (works without an installed app, most reliable in-market); in-app/dashboard notification center as a v1.1 supplement; push notifications deferred until there's a real app to push to.
- **Time storage**: store everything in UTC, render in the provider's local timezone. Cheap to get right now, painful to fix later.

---

## 11. Testing Plan for a "Complete, E2E-Tested v1"

- **Unit** — price/duration calculation from selected services; availability calculation (template − exceptions − reservations − buffer); cancellation-window eligibility; no-show state transitions.
- **Integration** — booking creation under concurrent requests for the same slot (the one not to skip); payment webhook handling, including idempotency (the gateway calling you twice shouldn't double-confirm a reservation or double-count revenue); OTP verification; provider approval flow.
- **End-to-end** (Playwright/Cypress) — provider signup → services + hours → admin approval → client visits profile → OTP → selects services → picks slot → pays (gateway sandbox) → both sides notified → cancel/reschedule → no-show flow in both directions.
- **Load/concurrency** — fire N simultaneous booking requests at the same slot; exactly one should succeed and the rest should fail gracefully with a clear "no longer available" response, not a 500 or a double booking.
- **Manual QA** — real gateway sandbox end to end, real SMS delivery, actual mobile browsers (most clients will book from a phone), RTL layout across the browsers you expect people to use.

Given your GitLab CI/CD background, wiring this suite to run on every merge request before deploy is the natural next step.

---

## 12. Security Checklist

- Never mark a reservation "paid" from a client-side redirect — always verify server-to-server with the gateway's own verify endpoint first.
- Rate-limit OTP requests per phone number and per IP.
- Authorization on every endpoint: a provider can only touch their own calendar/services; a client can only touch their own reservation.
- Validate service durations and prices server-side (no negative or absurd values slipping through).
- Never expose a client's phone number to anyone except the matched provider, and only after payment.
- HTTPS everywhere; short-lived, properly scoped auth tokens.

---

## 13. Go-to-Market Notes

- Launch with one vertical (barbers, or whichever of the three you have the warmest first relationships with) rather than all three at once — the calendar/payment core is shared, but the portfolio/photo emphasis differs enough between a barber and a tattoo artist that nailing both from day one splits your attention.
- Explicitly leave "doctors" and other high-stakes verticals for after v1 — medical scheduling drags in privacy and liability considerations you don't want mixed into your first launch.
- A free trial period for a provider's first month or two lowers the barrier for an unproven product with an unusual payment model (upfront payment, delayed payout) — worth considering even though it's revenue you're not collecting on day one.
- Track from day one, even in a spreadsheet: bookings created, completion rate, no-show rate (both directions), payment success rate, and provider retention month over month. These numbers will tell you whether v1 is actually working before you invest further.

---

## 14. Open Decisions

Things left for you to decide, because they change the product materially:

1. **Discovery model.** Are clients arriving purely via a shared link (Calendly-style — the provider already has an audience), or do you also want in-app browse/search so new clients discover providers through Uranium itself? This affects how much SEO/directory investment is worth making now versus later. Default assumption above: start link-first, keep the SSR/link-preview groundwork cheap either way, revisit a directory once there are real providers to list.
2. **What "blocked" means for late cancellations.** Clients can change a booking 2–3h before start — does attempting to cancel inside that window simply get refused in the UI (the client is just stuck with the booking), or does it forfeit the payment like a no-show? These are different guarantees to a client and worth deciding explicitly rather than discovering the answer when someone hits the edge case.
3. **Payout cadence.** Monthly is a real, defensible fraud/dispute buffer, but it's a long working-capital gap for someone used to same-day cash — worth weighing as an adoption risk for your first few providers, not just a settlement detail. Bi-weekly keeps most of the buffer with less friction, if that's a lever you're willing to pull.
4. **Full prepayment vs. deposit.** 100% prepayment is what makes the no-show guarantee work, but it's also real friction for a casual, low-stakes service like a haircut, where pay-after is the norm most places. Worth going in aware of that trade-off, even if you keep the design as specified.
5. **Which gateway first.** Zarinpal, IDPay, and Zibal are all reasonable; the deciding factors are usually your current business registration status and whichever sandbox is least painful to integrate. Worth spiking against two of them for a day before committing.
