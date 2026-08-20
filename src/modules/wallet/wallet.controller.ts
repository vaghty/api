import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { WalletService } from './wallet.service';
import {
  WalletBalanceResponse,
  WalletEntryResponse,
} from './dto/wallet.response';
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
import { LedgerOwnerType } from '../../common/enums';

/**
 * Read-only, by design. A balance only ever moves as the consequence of
 * something else — a refund, a settled booking, a payout — so there is no
 * endpoint that adjusts one directly. Anything that could top up or drain a
 * wallet on request would be a way to move money without a reason attached
 * to it, which is exactly what the ledger exists to prevent.
 */
@ApiTags('wallet')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get('clients/me/wallet')
  @Roles('client')
  @ApiOperation({
    summary: 'Your credit balance, spendable on future bookings.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async clientBalance(
    @CurrentUser() user: JwtPayload,
  ): Promise<WalletBalanceResponse> {
    return {
      balanceRial: await this.wallet.getClientBalance(user.sub),
      // A client can never owe Vaghty money.
      canGoNegative: false,
    };
  }

  @Get('clients/me/wallet/ledger')
  @Roles('client')
  @ApiOperation({ summary: 'Every movement of your wallet balance.' })
  @ApiPaginatedResponse(WalletEntryResponse)
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async clientStatement(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<WalletEntryResponse>> {
    const statement = await this.wallet.getStatement(
      LedgerOwnerType.CLIENT,
      user.sub,
      query.page,
      query.limit,
    );
    return Paginated.of(
      statement.rows.map((row) => WalletEntryResponse.fromPosting(row)),
      statement.total,
      query,
    );
  }

  @Get('providers/me/wallet')
  @Roles('provider')
  @ApiOperation({
    summary: 'Your earnings balance, paid out to your registered IBAN.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async providerBalance(
    @CurrentUser() user: JwtPayload,
  ): Promise<WalletBalanceResponse> {
    return {
      balanceRial: await this.wallet.getProviderBalance(user.sub),
      // A provider can carry a real debt — a compensation charge, or a refund
      // that landed after their earnings were already paid out. Payouts stay
      // blocked until it clears.
      canGoNegative: true,
    };
  }

  @Get('providers/me/wallet/ledger')
  @Roles('provider')
  @ApiOperation({ summary: 'Every movement of your earnings balance.' })
  @ApiPaginatedResponse(WalletEntryResponse)
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async providerStatement(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<WalletEntryResponse>> {
    const statement = await this.wallet.getStatement(
      LedgerOwnerType.PROVIDER,
      user.sub,
      query.page,
      query.limit,
    );
    return Paginated.of(
      statement.rows.map((row) => WalletEntryResponse.fromPosting(row)),
      statement.total,
      query,
    );
  }
}
