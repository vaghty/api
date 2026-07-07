import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { OwnershipGuard } from './ownership.guard';
import { OwnershipMeta } from '../decorators/check-ownership.decorator';
import { DomainException } from '../exceptions/domain.exception';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/** Stand-in entity token; the guard only uses it to pick a repository. */
class Reservation {}

const META: OwnershipMeta = {
  entity: Reservation,
  ownerFields: { client: 'clientId', provider: 'providerId' },
  param: 'id',
};

/** Builds a guard whose repository.findOne resolves to `row`, plus a fake ctx. */
function setup(
  user: JwtPayload | undefined,
  row: Record<string, unknown> | null,
  meta: OwnershipMeta | undefined,
) {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(meta),
  } as unknown as Reflector;

  const findOne = jest.fn().mockResolvedValue(row);
  const dataSource = {
    getRepository: jest.fn().mockReturnValue({ findOne }),
  } as unknown as DataSource;

  const request: {
    user?: JwtPayload;
    params: Record<string, string>;
    ownedResource?: unknown;
  } = { user, params: { id: 'res-1' } };

  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;

  return { guard: new OwnershipGuard(reflector, dataSource), context, request };
}

const client = (id: string): JwtPayload => ({
  sub: id,
  role: 'client',
  phone: '+989123456789',
});

describe('OwnershipGuard', () => {
  it('passes when no @CheckOwnership metadata is present (opt-in)', async () => {
    const { guard, context } = setup(client('c1'), null, undefined);
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('lets the owner through and attaches the loaded row to the request', async () => {
    const row = { id: 'res-1', clientId: 'c1', providerId: 'p1' };
    const { guard, context, request } = setup(client('c1'), row, META);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.ownedResource).toBe(row);
  });

  it('rejects a different user with FORBIDDEN_NOT_OWNER (403)', async () => {
    const row = { id: 'res-1', clientId: 'someone-else', providerId: 'p1' };
    const { guard, context } = setup(client('c1'), row, META);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: 'FORBIDDEN_NOT_OWNER',
    });
  });

  it('returns NOT_FOUND (404) when the row does not exist', async () => {
    const { guard, context } = setup(client('c1'), null, META);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('lets an admin bypass ownership entirely', async () => {
    const row = { id: 'res-1', clientId: 'c1', providerId: 'p1' };
    const admin: JwtPayload = {
      sub: 'a1',
      role: 'admin',
      phone: '+989000000000',
    };
    const { guard, context, request } = setup(admin, row, META);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.ownedResource).toBe(row);
  });

  it('rejects a role with no mapped owner field with FORBIDDEN_NOT_OWNER (403)', async () => {
    const row = { id: 'res-1', clientId: 'c1' }; // no providerId ownership here
    const providerOnClientResource: OwnershipMeta = {
      entity: Reservation,
      ownerFields: { client: 'clientId' }, // provider intentionally unmapped
      param: 'id',
    };
    const provider: JwtPayload = {
      sub: 'p1',
      role: 'provider',
      phone: '+989120000000',
    };
    const { guard, context } = setup(provider, row, providerOnClientResource);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      DomainException,
    );
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: 'FORBIDDEN_NOT_OWNER',
    });
  });
});
