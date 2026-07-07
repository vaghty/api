import { SetMetadata } from '@nestjs/common';
import type { EntityClassOrSchema } from '@nestjs/typeorm/dist/interfaces/entity-class-or-schema.type';

/** Metadata key OwnershipGuard reads to learn what it is guarding. */
export const OWNERSHIP_METADATA = 'ownership';

/**
 * Describes, for one route, which entity backs the `:param` id and which
 * column identifies its owner per caller role. Kept declarative so a single
 * generic OwnershipGuard can enforce "you can only touch your own resource"
 * across every module without a bespoke guard per entity.
 */
export interface OwnershipMeta {
  /** The entity whose row the route param identifies (e.g. Reservation). */
  entity: EntityClassOrSchema;
  /**
   * Owner column per role — a client owns via clientId, a provider via
   * providerId. A role absent from this map is never an owner (→ 403).
   * Admins bypass ownership entirely and are intentionally not listed here.
   */
  ownerFields: Partial<Record<'client' | 'provider', string>>;
  /** Route param holding the resource id. Defaults to 'id'. */
  param?: string;
}

/**
 * Marks a handler for OwnershipGuard. Example:
 *   @CheckOwnership({ entity: Reservation,
 *                     ownerFields: { client: 'clientId', provider: 'providerId' } })
 */
export const CheckOwnership = (meta: OwnershipMeta) =>
  SetMetadata(OWNERSHIP_METADATA, meta);
