import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Vertical } from '../entities/vertical.entity';

/** The ONLY class allowed to touch TypeORM for the verticals table. */
@Injectable()
export class VerticalRepository {
  constructor(
    @InjectRepository(Vertical)
    private readonly repo: Repository<Vertical>,
  ) {}

  /**
   * The public taxonomy: active verticals in display order.
   *
   * Retired verticals are excluded here rather than by the caller, because
   * every caller wants the same thing — a picker must not offer a market
   * that is closed, and a discovery facet must not show one nobody can be
   * found in. The providers already ON a retired vertical keep working; the
   * FK makes deleting one impossible, which is why retirement is a flag.
   */
  listActive(): Promise<Vertical[]> {
    return this.repo.find({
      where: { isActive: true },
      order: { sortOrder: 'ASC', slug: 'ASC' },
    });
  }
}
