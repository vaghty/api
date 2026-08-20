import { Injectable } from '@nestjs/common';
import { Service } from './entities/service.entity';
import { ServiceRepository } from './repositories/service.repository';
import { CreateServiceDto } from './dto/create-service.dto';
import { UpdateServiceDto } from './dto/update-service.dto';
import { ServiceResponse } from './dto/service.response';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * Services CRUD, scoped entirely to the calling provider. Bounds (duration
 * 5-480 min, price >= 0) are enforced by CreateServiceDto/UpdateServiceDto's
 * class-validator decorators, which run inside the global, backend-only
 * I18nValidationPipe — that already IS the "server-side, not client-trusted"
 * check the product spec calls for (docs/vaghty.md §12), so it isn't
 * re-implemented here.
 */
@Injectable()
export class ServicesService {
  constructor(private readonly serviceRepository: ServiceRepository) {}

  async list(providerId: string): Promise<ServiceResponse[]> {
    const services = await this.serviceRepository.listByProvider(providerId);
    return services.map((service) => ServiceResponse.fromEntity(service));
  }

  async create(
    providerId: string,
    dto: CreateServiceDto,
  ): Promise<ServiceResponse> {
    const service = await this.serviceRepository.insert({
      providerId,
      name: dto.name,
      durationMin: dto.durationMin,
      priceRial: dto.priceRial,
      // Undefined lets the column default (true) stand rather than writing
      // an explicit value the caller never asked for.
      ...(dto.isFullPrice !== undefined
        ? { isFullPrice: dto.isFullPrice }
        : {}),
    });
    return ServiceResponse.fromEntity(service);
  }

  async update(
    providerId: string,
    serviceId: string,
    dto: UpdateServiceDto,
  ): Promise<ServiceResponse> {
    const existing = await this.findOwnedOrThrow(providerId, serviceId);

    const patch: Partial<
      Pick<Service, 'name' | 'durationMin' | 'priceRial' | 'isFullPrice'>
    > = {};
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.durationMin !== undefined) patch.durationMin = dto.durationMin;
    if (dto.priceRial !== undefined) patch.priceRial = dto.priceRial;
    if (dto.isFullPrice !== undefined) patch.isFullPrice = dto.isFullPrice;

    // Edits never retroactively touch historical reservations — line-item
    // snapshots captured at booking time guarantee that regardless of what
    // changes here (see ReservationLineItem). An empty patch skips the write
    // entirely rather than calling update() with zero columns to set.
    if (Object.keys(patch).length === 0) {
      return ServiceResponse.fromEntity(existing);
    }
    const service = await this.serviceRepository.update(serviceId, patch);
    return ServiceResponse.fromEntity(service);
  }

  async deactivate(providerId: string, serviceId: string): Promise<void> {
    await this.findOwnedOrThrow(providerId, serviceId);
    await this.serviceRepository.deactivate(serviceId);
  }

  /** id + providerId both in the WHERE — a foreign provider's service id is a 404, never a 403 leak of its existence. */
  private async findOwnedOrThrow(
    providerId: string,
    serviceId: string,
  ): Promise<Service> {
    const service = await this.serviceRepository.findOwned(
      serviceId,
      providerId,
    );
    if (!service) {
      throw new DomainException('NOT_FOUND');
    }
    return service;
  }
}
