import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { BookingAttribution } from '../entities/booking-attribution.entity';
import { AttributionSource } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for the booking_attributions table. */
@Injectable()
export class BookingAttributionRepository {
  constructor(
    @InjectRepository(BookingAttribution)
    private readonly repo: Repository<BookingAttribution>,
  ) {}

  private scoped(em?: EntityManager): Repository<BookingAttribution> {
    return em ? em.getRepository(BookingAttribution) : this.repo;
  }

  /** Insert-only: there is deliberately no update method (see the entity header). */
  insert(
    data: {
      reservationId: string;
      source: AttributionSource;
      deeplinkId?: string | null;
      campaignRef?: string | null;
      firstTouchAt?: Date | null;
    },
    em: EntityManager,
  ): Promise<BookingAttribution> {
    const repo = this.scoped(em);
    return repo.save(
      repo.create({
        ...data,
        deeplinkId: data.deeplinkId ?? null,
        campaignRef: data.campaignRef ?? null,
        firstTouchAt: data.firstTouchAt ?? null,
      }),
    );
  }

  findByReservationId(
    reservationId: string,
    em?: EntityManager,
  ): Promise<BookingAttribution | null> {
    return this.scoped(em).findOne({ where: { reservationId } });
  }
}
