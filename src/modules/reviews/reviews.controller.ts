import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReviewsService } from './reviews.service';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReviewResponse } from './dto/review.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * The write side of reviews. Reading them is public and lives on
 * PublicController, beside the profile they belong to.
 */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('reservations')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post(':id/review')
  @Roles('client')
  @ApiOperation({
    summary:
      'Rate a completed visit. Once per reservation, and only by the client ' +
      'who was booked in.',
  })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'REVIEW_NOT_ALLOWED',
    'REVIEW_ALREADY_EXISTS',
  )
  create(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreateReviewDto,
  ): Promise<ReviewResponse> {
    return this.reviews.create(user.sub, id, dto);
  }
}
