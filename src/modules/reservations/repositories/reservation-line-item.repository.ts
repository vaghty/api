import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ReservationLineItem } from '../entities/reservation-line-item.entity';

type LineItemInsertData = Pick<
  ReservationLineItem,
  | 'reservationId'
  | 'serviceId'
  | 'serviceNameSnapshot'
  | 'durationMinSnapshot'
  | 'priceRialSnapshot'
>;

/**
 * The ONLY class allowed to touch TypeORM for the reservation_line_items
 * table. name/duration/price are snapshotted here at booking time (see the
 * entity's own header) — this repository never re-reads the live Service
 * row, by design.
 */
@Injectable()
export class ReservationLineItemRepository {
  constructor(
    @InjectRepository(ReservationLineItem)
    private readonly repo: Repository<ReservationLineItem>,
  ) {}

  /**
   * `em` is REQUIRED — always inserted in the same transaction as
   * ReservationRepository.insertHold. A hold with zero line items, or line
   * items with no matching hold, is a broken invariant that must never be
   * observable outside a transaction boundary.
   */
  insertMany(
    items: LineItemInsertData[],
    em: EntityManager,
  ): Promise<ReservationLineItem[]> {
    const repo = em.getRepository(ReservationLineItem);
    return repo.save(repo.create(items));
  }

  listByReservation(reservationId: string): Promise<ReservationLineItem[]> {
    return this.repo.find({ where: { reservationId } });
  }
}
