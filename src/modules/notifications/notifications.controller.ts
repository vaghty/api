import { Body, Controller, Get, Patch, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { NotificationRepository } from './repositories/notification.repository';
import { MarkNotificationsReadDto } from './dto/mark-notifications-read.dto';
import {
  MarkReadResponse,
  NotificationResponse,
  UnreadCountResponse,
} from './dto/notification.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { PaginationQueryDto } from '../../common/dto/pagination.query';
import { Paginated } from '../../common/dto/paginated.response';
import { AuthSubjectType } from '../../common/enums';

/**
 * B8 — the provider's and client's own notification inbox.
 *
 * ── WHY THIS TABLE HAD NO CONTROLLER UNTIL NOW ────────────────────────────
 *
 * `notifications` was built as an OUTBOUND AUDIT LOG: rows written by
 * whatever action triggered them and consumed by the SMS queue worker. It
 * was never read by a person. Putting an inbox on it is therefore a genuine
 * change of purpose, and two consequences follow that are worth stating
 * rather than discovering:
 *
 * 1. A row can be `failed` and still appear here. That is correct. "We could
 *    not reach your phone" is exactly when the in-app copy matters most, and
 *    hiding failures would make the app quietest precisely when SMS is down.
 * 2. `status` and `readAt` are independent (see the entity). Nothing in this
 *    controller derives one from the other.
 *
 * ── WHY ONE CONTROLLER FOR BOTH ROLES ─────────────────────────────────────
 *
 * Full literal per-method paths under two URL families, the same shape
 * PayoutsController and WalletController already use. The alternative — two
 * controllers over one repository — would duplicate the ownership argument,
 * and the ownership argument is the entire security surface here.
 *
 * Ownership is inherent: `recipientType` comes from the JWT's role and
 * `recipientId` from its subject, and both are part of every WHERE clause.
 * There is no route that takes a recipient as a parameter, so there is
 * nothing for an OwnershipGuard to check.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class NotificationsController {
  constructor(private readonly notifications: NotificationRepository) {}

  @Get('providers/me/notifications')
  @Roles('provider')
  @ApiOperation({ summary: 'Your notifications, newest first.' })
  @ApiPaginatedResponse(NotificationResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listForProvider(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<NotificationResponse>> {
    return this.list(AuthSubjectType.PROVIDER, user.sub, query);
  }

  @Get('providers/me/notifications/unread-count')
  @Roles('provider')
  @ApiOperation({
    summary: 'How many notifications you have not read.',
    description:
      'The bell badge. Backed by a partial index over exactly this ' +
      'predicate, so its cost tracks the size of the backlog rather than ' +
      'the size of the log.',
  })
  @ApiOkResponse({ type: UnreadCountResponse })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async unreadForProvider(
    @CurrentUser() user: JwtPayload,
  ): Promise<UnreadCountResponse> {
    return {
      unread: await this.notifications.countUnread(
        AuthSubjectType.PROVIDER,
        user.sub,
      ),
    };
  }

  @Patch('providers/me/notifications')
  @Roles('provider')
  @ApiOperation({
    summary: 'Mark notifications read. Omit `ids` to mark all of them.',
    description:
      'Idempotent: an already-read notification keeps its original ' +
      '`readAt`, so a retrying client cannot rewrite when you first saw ' +
      'something. `marked: 0` means there was nothing left to mark.',
  })
  @ApiOkResponse({ type: MarkReadResponse })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  markReadForProvider(
    @CurrentUser() user: JwtPayload,
    @Body() dto: MarkNotificationsReadDto,
  ): Promise<MarkReadResponse> {
    return this.markRead(AuthSubjectType.PROVIDER, user.sub, dto);
  }

  @Get('clients/me/notifications')
  @Roles('client')
  @ApiOperation({ summary: 'Your notifications, newest first.' })
  @ApiPaginatedResponse(NotificationResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listForClient(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<NotificationResponse>> {
    return this.list(AuthSubjectType.CLIENT, user.sub, query);
  }

  @Get('clients/me/notifications/unread-count')
  @Roles('client')
  @ApiOperation({ summary: 'How many notifications you have not read.' })
  @ApiOkResponse({ type: UnreadCountResponse })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async unreadForClient(
    @CurrentUser() user: JwtPayload,
  ): Promise<UnreadCountResponse> {
    return {
      unread: await this.notifications.countUnread(
        AuthSubjectType.CLIENT,
        user.sub,
      ),
    };
  }

  @Patch('clients/me/notifications')
  @Roles('client')
  @ApiOperation({ summary: 'Mark notifications read. Omit `ids` to mark all.' })
  @ApiOkResponse({ type: MarkReadResponse })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  markReadForClient(
    @CurrentUser() user: JwtPayload,
    @Body() dto: MarkNotificationsReadDto,
  ): Promise<MarkReadResponse> {
    return this.markRead(AuthSubjectType.CLIENT, user.sub, dto);
  }

  // The two role-specific route pairs differ only in the recipient type they
  // pass, so the actual work lives here once. This is the only "business
  // logic" in the class and it is two lines of mapping — everything that
  // could be got wrong is in the repository, under test.

  private async list(
    recipientType: AuthSubjectType,
    recipientId: string,
    query: PaginationQueryDto,
  ): Promise<Paginated<NotificationResponse>> {
    const [rows, total] = await this.notifications.listByRecipientPaged(
      recipientType,
      recipientId,
      query.page,
      query.limit,
    );
    return Paginated.of(rows.map(NotificationResponse.fromEntity), total, query);
  }

  private async markRead(
    recipientType: AuthSubjectType,
    recipientId: string,
    dto: MarkNotificationsReadDto,
  ): Promise<MarkReadResponse> {
    return {
      marked: await this.notifications.markRead(
        recipientType,
        recipientId,
        dto.ids,
      ),
    };
  }
}
