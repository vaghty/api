import { ValueTransformer } from 'typeorm';

/**
 * node-postgres returns bigint columns as strings, since a Postgres bigint can
 * exceed JS's safe integer range. Rial amounts in this app never come close to
 * that range (Number.MAX_SAFE_INTEGER is ~9 quadrillion), so it's safe to
 * convert to a plain JS number for ergonomics here — but keep that reasoning
 * local to this one transformer rather than assuming it for every future
 * bigint column.
 */
export const bigintNumberTransformer: ValueTransformer = {
  to: (value?: number) => value,
  from: (value?: string): number | undefined =>
    value === undefined || value === null ? value : Number(value),
};
