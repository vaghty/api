import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

/**
 * Minimal, dependency-free (beyond `pg`, already a project dependency)
 * fixture seeding for the load scripts — deliberately NOT importing
 * anything from `src/` or `dist/`, so these scripts stay standalone
 * operational tooling rather than coupling to the app's internal module
 * graph. IDs and timestamps are generated client-side rather than relying
 * on DB column defaults, so these inserts are self-contained and explicit.
 */

export interface SeededProvider {
  id: string;
  username: string;
}

export interface SeededService {
  id: string;
}

export interface SeededClient {
  id: string;
  phone: string;
}

export async function connect(databaseUrl: string): Promise<Client> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  return client;
}

/** An approved provider, immediately bookable (no admin-approval round trip needed for a load script). */
export async function seedApprovedProvider(
  db: Client,
  label: string,
): Promise<SeededProvider> {
  const id = randomUUID();
  const username = `load_${label}_${Date.now()}`;
  const phone = `+989${String(Date.now()).slice(-9)}`;
  const now = new Date();
  await db.query(
    `INSERT INTO providers
       (id, username, phone, phone_verified_at, display_name, category, status, subscription_status, preferred_lang, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'barber', 'approved', 'active', 'fa', $6, $6)`,
    [id, username, phone, now, `Load Test Provider ${label}`, now],
  );
  return { id, username };
}

/** A 30-minute service on the seeded provider. */
export async function seedService(
  db: Client,
  providerId: string,
  priceRial = 500_000,
): Promise<SeededService> {
  const id = randomUUID();
  const now = new Date();
  await db.query(
    `INSERT INTO services (id, provider_id, name, duration_min, price_rial, active, created_at, updated_at)
     VALUES ($1, $2, 'Load Test Service', 30, $3, true, $4, $4)`,
    [id, providerId, priceRial, now],
  );
  return { id };
}

/** Full-week 09:00-20:00 template so any daytime slot is bookable. */
export async function seedFullWeekWorkingHours(db: Client, providerId: string): Promise<void> {
  const now = new Date();
  for (let dayOfWeek = 0; dayOfWeek <= 6; dayOfWeek++) {
    await db.query(
      `INSERT INTO working_hours (id, provider_id, day_of_week, start_time, end_time, created_at, updated_at)
       VALUES ($1, $2, $3, '09:00', '20:00', $4, $4)`,
      [randomUUID(), providerId, dayOfWeek, now],
    );
  }
}

export async function seedClients(db: Client, count: number): Promise<SeededClient[]> {
  const now = new Date();
  const clients: SeededClient[] = [];
  for (let i = 0; i < count; i++) {
    const id = randomUUID();
    const phone = `+989${String(Date.now() + i).slice(-9)}`;
    await db.query(
      `INSERT INTO clients (id, phone, phone_verified_at, preferred_lang, created_at, updated_at)
       VALUES ($1, $2, $3, 'fa', $3, $3)`,
      [id, phone, now],
    );
    clients.push({ id, phone });
  }
  return clients;
}

export async function countOtpCodesForPhone(db: Client, phone: string): Promise<number> {
  const result = await db.query(
    `SELECT COUNT(*)::int AS count FROM otp_codes WHERE phone = $1`,
    [phone],
  );
  return result.rows[0].count;
}
