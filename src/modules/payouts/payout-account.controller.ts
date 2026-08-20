import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PayoutAccountService } from './payout-account.service';
import {
  PayoutAccountResponse,
  RegisterPayoutAccountDto,
} from './dto/payout-account.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * Where a provider's earnings go. Self-service, but verified by the bank
 * rather than by us — an IBAN typo here sends real money to a stranger, and
 * an Iranian transfer is not reversible on request.
 */
@ApiTags('payouts')
@ApiBearerAuth()
@Controller('providers/me/payout-account')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class PayoutAccountController {
  constructor(private readonly accounts: PayoutAccountService) {}

  @Get()
  @Roles('provider')
  @ApiOperation({ summary: 'Your registered bank account and its status.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'PAYOUT_ACCOUNT_MISSING')
  async show(@CurrentUser() user: JwtPayload): Promise<PayoutAccountResponse> {
    const account = await this.accounts.get(user.sub);
    if (!account) {
      throw new DomainException('PAYOUT_ACCOUNT_MISSING');
    }
    return PayoutAccountResponse.fromEntity(account);
  }

  @Post()
  @Roles('provider')
  @ApiOperation({
    summary: 'Register or replace your bank account, and verify it.',
    description:
      'Replacing the IBAN clears any previous verification — a changed ' +
      'account is an unverified account.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'VALIDATION_ERROR')
  async register(
    @CurrentUser() user: JwtPayload,
    @Body() dto: RegisterPayoutAccountDto,
  ): Promise<PayoutAccountResponse> {
    const account = await this.accounts.register(user.sub, dto);
    return PayoutAccountResponse.fromEntity(account);
  }

  @Post('verify')
  @Roles('provider')
  @ApiOperation({
    summary: 'Re-run verification, after fixing whatever the bank objected to.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'PAYOUT_ACCOUNT_MISSING')
  async verify(
    @CurrentUser() user: JwtPayload,
  ): Promise<PayoutAccountResponse> {
    const account = await this.accounts.verify(user.sub);
    return PayoutAccountResponse.fromEntity(account);
  }
}
