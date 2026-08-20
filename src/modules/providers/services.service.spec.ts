import { ServicesService } from './services.service';

function makeDeps() {
  const serviceRepository = {
    listByProvider: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    deactivate: jest.fn(),
    findOwned: jest.fn(),
  };
  return { serviceRepository };
}

function makeService(deps: ReturnType<typeof makeDeps>): ServicesService {
  return new ServicesService(deps.serviceRepository as never);
}

function makeEntity(overrides: Record<string, unknown> = {}) {
  return {
    id: 'service-1',
    providerId: 'provider-1',
    name: 'Haircut',
    durationMin: 30,
    priceRial: 500_000,
    active: true,
    ...overrides,
  };
}

describe('ServicesService', () => {
  describe('list', () => {
    it('maps every row through ServiceResponse.fromEntity', async () => {
      const deps = makeDeps();
      deps.serviceRepository.listByProvider.mockResolvedValue([makeEntity()]);
      const service = makeService(deps);

      const result = await service.list('provider-1');

      expect(result).toEqual([
        {
          id: 'service-1',
          name: 'Haircut',
          durationMin: 30,
          priceRial: 500_000,
          active: true,
        },
      ]);
    });
  });

  describe('create', () => {
    it('inserts with the providerId attached and maps the result', async () => {
      const deps = makeDeps();
      deps.serviceRepository.insert.mockResolvedValue(makeEntity());
      const service = makeService(deps);

      const result = await service.create('provider-1', {
        name: 'Haircut',
        durationMin: 30,
        priceRial: 500_000,
      });

      expect(deps.serviceRepository.insert).toHaveBeenCalledWith({
        providerId: 'provider-1',
        name: 'Haircut',
        durationMin: 30,
        priceRial: 500_000,
      });
      expect(result.id).toBe('service-1');
    });
  });

  describe('update', () => {
    it('throws NOT_FOUND for a service the provider does not own', async () => {
      const deps = makeDeps();
      deps.serviceRepository.findOwned.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.update('provider-1', 'service-x', { name: 'New' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(deps.serviceRepository.update).not.toHaveBeenCalled();
    });

    it('builds a patch of only the provided fields', async () => {
      const deps = makeDeps();
      deps.serviceRepository.findOwned.mockResolvedValue(makeEntity());
      deps.serviceRepository.update.mockResolvedValue(
        makeEntity({ priceRial: 600_000 }),
      );
      const service = makeService(deps);

      const result = await service.update('provider-1', 'service-1', {
        priceRial: 600_000,
      });

      expect(deps.serviceRepository.update).toHaveBeenCalledWith('service-1', {
        priceRial: 600_000,
      });
      expect(result.priceRial).toBe(600_000);
    });

    it('short-circuits to the existing entity for an empty patch, skipping the write', async () => {
      const deps = makeDeps();
      deps.serviceRepository.findOwned.mockResolvedValue(makeEntity());
      const service = makeService(deps);

      const result = await service.update('provider-1', 'service-1', {});

      expect(deps.serviceRepository.update).not.toHaveBeenCalled();
      expect(result.id).toBe('service-1');
    });
  });

  describe('deactivate', () => {
    it('throws NOT_FOUND for a service the provider does not own', async () => {
      const deps = makeDeps();
      deps.serviceRepository.findOwned.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.deactivate('provider-1', 'service-x'),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(deps.serviceRepository.deactivate).not.toHaveBeenCalled();
    });

    it('deactivates an owned service', async () => {
      const deps = makeDeps();
      deps.serviceRepository.findOwned.mockResolvedValue(makeEntity());
      const service = makeService(deps);

      await service.deactivate('provider-1', 'service-1');

      expect(deps.serviceRepository.deactivate).toHaveBeenCalledWith(
        'service-1',
      );
    });
  });
});
