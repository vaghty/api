import { ApiProperty } from '@nestjs/swagger';
import { Review } from '../entities/review.entity';

export class ReviewResponse {
  @ApiProperty()
  id: string;

  @ApiProperty({ example: 5 })
  rating: number;

  // `type: String` is not optional here: without it Swagger infers `object`
  // for a nullable field and the generated frontend type becomes
  // `Record<string, unknown> | null` — which compiles on the server and fails
  // at the call site in both apps.
  @ApiProperty({ type: String, nullable: true, example: 'اصلاح تمیز بود.' })
  comment: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: Date;

  /**
   * The reviewer's given name only, and null when they never set one.
   *
   * Never the phone number and never the full record: this is the one place
   * in the product where one client's data is rendered to another, and §20's
   * messaging guardrails apply. A first name is what makes a review read as
   * written by a person; anything more identifies them to strangers.
   */
  @ApiProperty({ type: String, nullable: true, example: 'سارا' })
  clientName: string | null;

  static fromEntity(review: Review, clientName: string | null): ReviewResponse {
    return {
      id: review.id,
      rating: review.rating,
      comment: review.comment,
      createdAt: review.createdAt,
      clientName,
    };
  }
}
