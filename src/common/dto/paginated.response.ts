import { ApiProperty } from '@nestjs/swagger';
import { PaginationQueryDto } from './pagination.query';

/**
 * Uniform envelope for every paginated list response (§C.8). `total` is the
 * unpaginated count so a client can compute page counts; `page`/`limit` echo
 * the request so the response is self-describing. Constructed via the static
 * `of()` factory to keep the shape consistent across all callers.
 */
export class Paginated<T> {
  @ApiProperty({ isArray: true, description: 'Items on the current page.' })
  items: T[];

  @ApiProperty({ description: 'Total number of items across all pages.' })
  total: number;

  @ApiProperty({ description: 'Current 1-based page number.' })
  page: number;

  @ApiProperty({ description: 'Items per page used for this response.' })
  limit: number;

  private constructor(items: T[], total: number, page: number, limit: number) {
    this.items = items;
    this.total = total;
    this.page = page;
    this.limit = limit;
  }

  /** Build a page response from the fetched rows, the total count, and the query. */
  static of<T>(
    items: T[],
    total: number,
    query: Pick<PaginationQueryDto, 'page' | 'limit'>,
  ): Paginated<T> {
    return new Paginated<T>(items, total, query.page, query.limit);
  }
}
