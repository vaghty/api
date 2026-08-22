import 'reflect-metadata';
import { AppDataSource } from '../data-source';
import { Provider } from '../../modules/providers/entities/provider.entity';
import { Service } from '../../modules/providers/entities/service.entity';
import { WorkingHours } from '../../modules/providers/entities/working-hours.entity';
import { Client } from '../../modules/clients/entities/client.entity';
import { Reservation } from '../../modules/reservations/entities/reservation.entity';
import { ReservationLineItem } from '../../modules/reservations/entities/reservation-line-item.entity';
import {
  ProviderStatus,
  ProviderCategory,
  SubscriptionStatus,
  Language,
  ReservationStatus,
} from '../../common/enums';

/**
 * Standalone mock-data seed (run via `yarn seed:mock`) — mirrors seed-admin.ts:
 * talks to Postgres through AppDataSource, bypasses Nest DI. Idempotent by
 * construction (looks up providers by username and clients by phone before
 * inserting), so re-running never duplicates rows.
 *
 * Seeds `approved` providers (the only status the public routes serve) with
 * Persian profiles, 3–6 active services, and Sat–Thu working hours whose
 * opening/closing times DELIBERATELY VARY per provider so the client
 * calendar's working-window trim is visibly different provider-to-provider
 * (one provider uses a split shift to exercise the mid-day gap case). Also
 * seeds test clients and a handful of confirmed reservations (best-effort).
 *
 * Booking fee is snapshotted at 500000 Rial (= 50,000 Toman), matching the
 * DEFAULT_BOOKING_FEE_RIAL fallback in config/configuration.ts.
 */

const BOOKING_FEE_RIAL = 500000;

// Sat–Thu in the entity's 0=Sun..6=Sat convention (Friday=5 is the weekend off).
const SAT_TO_THU = [0, 1, 2, 3, 4, 6];

type Shift = { startTime: string; endTime: string }[];

// Per-day shift templates — the same shape applies to every working day.
const SHIFTS: Record<string, Shift> = {
  morning: [{ startTime: '08:30', endTime: '14:00' }],
  standard: [{ startTime: '09:00', endTime: '20:00' }],
  late: [{ startTime: '10:00', endTime: '22:00' }],
  evening: [{ startTime: '13:00', endTime: '21:00' }],
  // Split shift: a mid-day break renders as an inactive gap inside the window.
  split: [
    { startTime: '09:00', endTime: '13:00' },
    { startTime: '16:00', endTime: '21:00' },
  ],
};

interface ServiceSeed {
  name: string;
  durationMin: number;
  priceRial: number;
}

interface ProviderSeed {
  username: string;
  displayName: string;
  category: ProviderCategory;
  bio: string;
  address: string;
  /**
   * City and approximate neighbourhood coordinates, for discovery
   * (`GET /public/search`). Every seeded provider carries them because a
   * search endpoint whose radius filter has never matched a row in
   * development is a search endpoint nobody has actually tested — the
   * distance maths, the bounding box and the haversine all have exactly one
   * chance to be wrong and no way to notice.
   *
   * The coordinates are neighbourhood centroids rounded to four decimals
   * (~11 m), which is the right precision for "a barber in Vanak" and is
   * deliberately not a real street address.
   */
  city: string;
  lat: number;
  lng: number;
  phone: string;
  shift: keyof typeof SHIFTS;
  services: ServiceSeed[];
}

// Persian service menus per vertical. Prices in Rial (÷10 for Toman on display).
const BARBER_SERVICES: ServiceSeed[] = [
  { name: 'اصلاح مو', durationMin: 30, priceRial: 1_800_000 },
  { name: 'اصلاح ریش', durationMin: 20, priceRial: 1_200_000 },
  { name: 'اصلاح مو و ریش', durationMin: 45, priceRial: 2_600_000 },
  { name: 'رنگ مو', durationMin: 60, priceRial: 4_500_000 },
  { name: 'کراتینه و حالت‌دهی', durationMin: 60, priceRial: 5_500_000 },
  { name: 'شستشو و سشوار', durationMin: 20, priceRial: 900_000 },
];

const TATTOO_SERVICES: ServiceSeed[] = [
  { name: 'تاتو کوچک', durationMin: 45, priceRial: 6_000_000 },
  { name: 'تاتو متوسط', durationMin: 60, priceRial: 12_000_000 },
  { name: 'مشاوره و طراحی', durationMin: 30, priceRial: 1_500_000 },
];

const MAKEUP_SERVICES: ServiceSeed[] = [
  { name: 'میکاپ عروس', durationMin: 60, priceRial: 15_000_000 },
  { name: 'میکاپ مجلسی', durationMin: 45, priceRial: 8_000_000 },
  { name: 'اصلاح ابرو', durationMin: 20, priceRial: 1_000_000 },
  { name: 'لیفت مژه', durationMin: 45, priceRial: 3_500_000 },
];

// A few services trimmed to 3–6 per provider from the vertical menu above.
function pick(list: ServiceSeed[], n: number): ServiceSeed[] {
  return list.slice(0, Math.min(n, list.length));
}

const PROVIDERS: ProviderSeed[] = [
  {
    username: 'reza_barber',
    displayName: 'آرایشگاه رضا',
    category: ProviderCategory.BARBER,
    bio: 'اصلاح مردانه، مدرن و کلاسیک. بیش از ۱۰ سال تجربه.',
    address: 'تهران، سعادت‌آباد، خیابان علامه',
    city: 'تهران',
    lat: 35.7877,
    lng: 51.3707,
    phone: '+989120000001',
    shift: 'standard',
    services: pick(BARBER_SERVICES, 6),
  },
  {
    username: 'amir_cut',
    displayName: 'باربرشاپ امیر',
    category: ProviderCategory.BARBER,
    bio: 'فیدینگ و اصلاح تخصصی آقایان.',
    address: 'تهران، ونک، خیابان گاندی',
    city: 'تهران',
    lat: 35.757,
    lng: 51.41,
    phone: '+989120000002',
    shift: 'late',
    services: pick(BARBER_SERVICES, 5),
  },
  {
    username: 'sina_style',
    displayName: 'سالن سینا',
    category: ProviderCategory.BARBER,
    bio: 'اصلاح و حالت‌دهی مو با جدیدترین متدها.',
    address: 'تهران، جردن، خیابان ناهید',
    city: 'تهران',
    lat: 35.769,
    lng: 51.418,
    phone: '+989120000003',
    shift: 'morning',
    services: pick(BARBER_SERVICES, 4),
  },
  {
    username: 'kaveh_barber',
    displayName: 'آرایشگاه کاوه',
    category: ProviderCategory.BARBER,
    bio: 'اصلاح کلاسیک با تیغ و صفا.',
    address: 'تهران، نارمک، میدان هلال احمر',
    city: 'تهران',
    lat: 35.742,
    lng: 51.503,
    phone: '+989120000004',
    shift: 'evening',
    services: pick(BARBER_SERVICES, 4),
  },
  {
    username: 'hossein_hair',
    displayName: 'هیر استودیو حسین',
    category: ProviderCategory.BARBER,
    bio: 'رنگ، مش و کراتینه تخصصی.',
    address: 'تهران، پاسداران، بوستان دوم',
    city: 'تهران',
    lat: 35.79,
    lng: 51.463,
    phone: '+989120000005',
    shift: 'split',
    services: pick(BARBER_SERVICES, 6),
  },
  {
    username: 'milad_barber',
    displayName: 'باربرشاپ میلاد',
    category: ProviderCategory.BARBER,
    bio: 'محیطی آرام و حرفه‌ای برای آقایان.',
    address: 'تهران، شهرک غرب، خیابان ایران‌زمین',
    city: 'تهران',
    lat: 35.762,
    lng: 51.369,
    phone: '+989120000006',
    shift: 'standard',
    services: pick(BARBER_SERVICES, 5),
  },
  {
    username: 'omid_cut',
    displayName: 'سالن امید',
    category: ProviderCategory.BARBER,
    bio: 'اصلاح سریع و تمیز.',
    address: 'تهران، تجریش، خیابان ولیعصر',
    city: 'تهران',
    lat: 35.799,
    lng: 51.427,
    phone: '+989120000007',
    shift: 'late',
    services: pick(BARBER_SERVICES, 4),
  },
  {
    username: 'behzad_barber',
    displayName: 'آرایشگاه بهزاد',
    category: ProviderCategory.BARBER,
    bio: 'اصلاح مو و ریش با بهترین کیفیت.',
    address: 'تهران، صادقیه، فلکه دوم',
    city: 'تهران',
    lat: 35.716,
    lng: 51.34,
    phone: '+989120000008',
    shift: 'morning',
    services: pick(BARBER_SERVICES, 5),
  },
  {
    username: 'navid_style',
    displayName: 'باربرشاپ نوید',
    category: ProviderCategory.BARBER,
    bio: 'استایلیست تخصصی مو.',
    address: 'تهران، میرداماد، خیابان شنگرف',
    city: 'تهران',
    lat: 35.764,
    lng: 51.426,
    phone: '+989120000009',
    shift: 'standard',
    services: pick(BARBER_SERVICES, 6),
  },
  {
    username: 'ali_barber',
    displayName: 'سالن علی',
    category: ProviderCategory.BARBER,
    bio: 'اصلاح آقایان، نوبت‌دهی آنلاین.',
    address: 'تهران، یوسف‌آباد، خیابان فتحی شقاقی',
    city: 'تهران',
    lat: 35.729,
    lng: 51.403,
    phone: '+989120000010',
    shift: 'evening',
    services: pick(BARBER_SERVICES, 4),
  },
  {
    username: 'saeed_barber',
    displayName: 'آرایشگاه سعید',
    category: ProviderCategory.BARBER,
    bio: 'خدمات کامل اصلاح مردانه.',
    address: 'تهران، گیشا، خیابان بیست‌وچهارم',
    city: 'تهران',
    lat: 35.734,
    lng: 51.38,
    phone: '+989120000011',
    shift: 'standard',
    services: pick(BARBER_SERVICES, 5),
  },
  {
    username: 'pouya_barber',
    displayName: 'باربرشاپ پویا',
    category: ProviderCategory.BARBER,
    bio: 'فیدینگ مدرن و طراحی خط ریش.',
    address: 'تهران، اقدسیه، خیابان موحد دانش',
    city: 'تهران',
    lat: 35.802,
    lng: 51.479,
    phone: '+989120000012',
    shift: 'late',
    services: pick(BARBER_SERVICES, 4),
  },
  {
    username: 'darya_ink',
    displayName: 'تاتو استودیو دریا',
    category: ProviderCategory.TATTOO_ARTIST,
    bio: 'طراحی و اجرای تاتوی اختصاصی.',
    address: 'تهران، اندرزگو، خیابان سلیمی',
    city: 'تهران',
    lat: 35.795,
    lng: 51.45,
    phone: '+989120000013',
    shift: 'evening',
    services: pick(TATTOO_SERVICES, 3),
  },
  {
    username: 'sara_makeup',
    displayName: 'میکاپ سارا',
    category: ProviderCategory.MAKEUP_ARTIST,
    bio: 'میکاپ عروس و مجلسی حرفه‌ای.',
    address: 'تهران، فرمانیه، خیابان لواسانی',
    city: 'تهران',
    lat: 35.798,
    lng: 51.464,
    phone: '+989120000014',
    shift: 'standard',
    services: pick(MAKEUP_SERVICES, 4),
  },
];

interface ClientSeed {
  phone: string;
  name: string | null;
}

const CLIENTS: ClientSeed[] = [
  { phone: '+989350000001', name: 'محمد رضایی' },
  { phone: '+989350000002', name: 'فاطمه احمدی' },
  { phone: '+989350000003', name: 'علی حسینی' },
  { phone: '+989350000004', name: 'زهرا کریمی' },
  { phone: '+989350000005', name: 'حسین موسوی' },
  { phone: '+989350000006', name: 'مریم جعفری' },
  { phone: '+989350000007', name: 'رضا قاسمی' },
  { phone: '+989350000008', name: 'سارا نوری' },
  { phone: '+989350000009', name: 'امیر صادقی' },
  { phone: '+989350000010', name: 'نگار محمدی' },
  { phone: '+989350000011', name: 'پارسا عباسی' },
  { phone: '+989350000012', name: 'الهام رحیمی' },
  { phone: '+989350000013', name: null },
  { phone: '+989350000014', name: null },
  { phone: '+989350000015', name: 'کیان یوسفی' },
  { phone: '+989350000016', name: 'شیما اکبری' },
  { phone: '+989350000017', name: 'بهنام رستمی' },
  { phone: '+989350000018', name: 'ندا سلطانی' },
];

/** A Tehran-local wall-clock instant (UTC+03:30, no DST) as a real Date. */
function tehranInstant(dateIso: string, hhmm: string): Date {
  return new Date(`${dateIso}T${hhmm}:00+03:30`);
}

/** 0=Sun..6=Sat weekday of a date, evaluated in Tehran. */
function tehranWeekday(dateIso: string): number {
  const wd = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    weekday: 'short',
  }).format(new Date(`${dateIso}T12:00:00+03:30`));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd);
}

/** YYYY-MM-DD of (now + days) in Tehran. */
function tehranDatePlus(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

async function seedMockData(): Promise<void> {
  await AppDataSource.initialize();

  const providerRepo = AppDataSource.getRepository(Provider);
  const serviceRepo = AppDataSource.getRepository(Service);
  const workingHoursRepo = AppDataSource.getRepository(WorkingHours);
  const clientRepo = AppDataSource.getRepository(Client);
  const reservationRepo = AppDataSource.getRepository(Reservation);
  const lineItemRepo = AppDataSource.getRepository(ReservationLineItem);

  try {
    let providersCreated = 0;
    // Keep the first standard-shift provider + its services for reservations.
    let firstStandard: { provider: Provider; services: Service[] } | null =
      null;

    for (const seed of PROVIDERS) {
      let provider = await providerRepo.findOne({
        where: { username: seed.username },
      });

      let services: Service[] = [];
      if (provider) {
        // Backfill geography onto rows seeded before providers had any.
        // The idempotency rule here is "never duplicate", not "never
        // update" — and a provider stuck without coordinates is invisible to
        // every radius search forever, which is exactly the silent-empty
        // result that makes discovery look broken rather than unseeded.
        // Guarded on absence so a hand-edited coordinate is never reverted.
        if (provider.latitude === null || provider.city === null) {
          provider.city ??= seed.city;
          provider.latitude ??= seed.lat;
          provider.longitude ??= seed.lng;
          provider = await providerRepo.save(provider);
        }
        services = await serviceRepo.find({
          where: { providerId: provider.id, active: true },
        });
      } else {
        provider = await providerRepo.save(
          providerRepo.create({
            username: seed.username,
            displayName: seed.displayName,
            category: seed.category,
            bio: seed.bio,
            address: seed.address,
            city: seed.city,
            latitude: seed.lat,
            longitude: seed.lng,
            phone: seed.phone,
            phoneVerifiedAt: new Date(),
            status: ProviderStatus.APPROVED,
            subscriptionStatus: SubscriptionStatus.ACTIVE,
            preferredLang: Language.FA,
          }),
        );

        services = await serviceRepo.save(
          seed.services.map((s) =>
            serviceRepo.create({
              providerId: provider!.id,
              name: s.name,
              durationMin: s.durationMin,
              priceRial: s.priceRial,
              active: true,
              isFullPrice: true,
            }),
          ),
        );

        const shift = SHIFTS[seed.shift];
        const rows: WorkingHours[] = [];
        for (const dayOfWeek of SAT_TO_THU) {
          for (const block of shift) {
            rows.push(
              workingHoursRepo.create({
                providerId: provider.id,
                dayOfWeek,
                startTime: block.startTime,
                endTime: block.endTime,
              }),
            );
          }
        }
        await workingHoursRepo.save(rows);
        providersCreated++;
        console.log(
          `[seed:mock] provider ${seed.username} (${seed.shift}) + ${services.length} services`,
        );
      }

      if (!firstStandard && seed.shift === 'standard') {
        firstStandard = { provider, services };
      }
    }

    let clientsCreated = 0;
    const createdClients: Client[] = [];
    for (const seed of CLIENTS) {
      let client = await clientRepo.findOne({ where: { phone: seed.phone } });
      if (!client) {
        client = await clientRepo.save(
          clientRepo.create({
            phone: seed.phone,
            name: seed.name,
            phoneVerifiedAt: new Date(),
            preferredLang: Language.FA,
          }),
        );
        clientsCreated++;
      }
      createdClients.push(client);
    }

    // Best-effort: a few confirmed reservations on the first standard provider,
    // a couple of days out and inside its 09:00–20:00 window, non-overlapping —
    // so the calendar shows "reserved" slots and clients have visible history.
    let reservationsCreated = 0;
    if (firstStandard && firstStandard.services.length > 0) {
      const { provider, services } = firstStandard;
      let dateIso = tehranDatePlus(2);
      if (tehranWeekday(dateIso) === 5) dateIso = tehranDatePlus(3); // avoid Friday

      const slots = [
        { start: '11:00', clientIdx: 0, svc: 0 },
        { start: '14:00', clientIdx: 1, svc: Math.min(1, services.length - 1) },
        { start: '16:30', clientIdx: 2, svc: 0 },
      ];

      for (const slot of slots) {
        try {
          const svc = services[slot.svc];
          const startTime = tehranInstant(dateIso, slot.start);
          const endTime = new Date(
            startTime.getTime() + svc.durationMin * 60_000,
          );
          const client = createdClients[slot.clientIdx];

          const existing = await reservationRepo.findOne({
            where: { providerId: provider.id, startTime },
          });
          if (existing) continue;

          const reservation = await reservationRepo.save(
            reservationRepo.create({
              providerId: provider.id,
              clientId: client.id,
              startTime,
              endTime,
              totalPriceRial: svc.priceRial,
              bookingFeeRial: BOOKING_FEE_RIAL,
              totalDurationMin: svc.durationMin,
              status: ReservationStatus.CONFIRMED,
              holdExpiresAt: null,
            }),
          );
          await lineItemRepo.save(
            lineItemRepo.create({
              reservationId: reservation.id,
              serviceId: svc.id,
              serviceNameSnapshot: svc.name,
              durationMinSnapshot: svc.durationMin,
              priceRialSnapshot: svc.priceRial,
            }),
          );
          reservationsCreated++;
        } catch (err) {
          console.warn(
            `[seed:mock] skipped a reservation (${slot.start}):`,
            (err as Error).message,
          );
        }
      }
    }

    console.log(
      `[seed:mock] done — providers +${providersCreated}, clients +${clientsCreated}, reservations +${reservationsCreated}`,
    );
  } finally {
    await AppDataSource.destroy();
  }
}

seedMockData()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('[seed:mock] failed:', error);
    process.exit(1);
  });
