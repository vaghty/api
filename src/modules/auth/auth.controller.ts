import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { I18nLang } from 'nestjs-i18n';
import { AuthService } from './auth.service';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { OtpRequestResponse } from './dto/otp-request.response';
import {
  AuthTokensResponse,
  VerifyOtpResponse,
} from './dto/auth-session.response';
import { OtpThrottlerGuard } from '../../common/guards/otp-throttler.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * The passwordless auth surface: request a code, verify it (which mints the
 * account on first use), rotate the session, and log out. This controller holds
 * zero business logic — it validates the body via a DTO, resolves the request
 * language for the OTP SMS, and delegates to AuthService. The OTP routes carry
 * OtpThrottlerGuard (per-IP cap); the per-phone cap lives in the service, so the
 * two rate-limit layers are independent. Refresh/logout carry ApiThrottlerGuard
 * (the generous catch-all tier) since neither had any rate limiting before
 * Phase 16 despite being reachable without an OTP. Each method declares its
 * @SkipThrottle set fully explicitly rather than relying on a class-level
 * default: this controller mixes routes with genuinely different active tiers
 * ('default' for OTP, 'api' for refresh/logout), and SkipThrottle merges
 * per-tier-key (method overrides class per key, falls through otherwise) — an
 * inherited class-level skip here would be easy to get subtly wrong.
 */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('otp/request')
  @UseGuards(OtpThrottlerGuard)
  @SkipThrottle({ public: true, paymentCallback: true, api: true })
  @ApiOperation({ summary: 'Send an OTP to a phone number for a given role.' })
  @ApiErrorResponses('VALIDATION_ERROR', 'OTP_RATE_LIMITED', 'OTP_COOLDOWN')
  requestOtp(
    @Body() dto: RequestOtpDto,
    // Resolved per-request language (?lang / x-lang / Accept-Language); used to
    // pick the SMS copy language since the recipient may have no stored row yet.
    @I18nLang() lang: string,
  ): Promise<OtpRequestResponse> {
    return this.authService.requestOtp(dto, lang);
  }

  @Post('otp/verify')
  @UseGuards(OtpThrottlerGuard)
  @SkipThrottle({ public: true, paymentCallback: true, api: true })
  @ApiOperation({
    summary:
      'Verify a code and issue tokens; creates the account on first use.',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'OTP_EXPIRED',
    'OTP_INVALID',
    'OTP_MAX_ATTEMPTS',
    'OTP_RATE_LIMITED',
    'UNAUTHORIZED',
  )
  verifyOtp(
    @Body() dto: VerifyOtpDto,
    @I18nLang() lang: string,
  ): Promise<VerifyOtpResponse> {
    return this.authService.verifyOtp(dto, lang);
  }

  @Post('refresh')
  @UseGuards(ApiThrottlerGuard)
  @SkipThrottle({ default: true, public: true, paymentCallback: true })
  @ApiOperation({ summary: 'Rotate a refresh token for a new token pair.' })
  @ApiErrorResponses('VALIDATION_ERROR', 'REFRESH_TOKEN_INVALID')
  refresh(@Body() dto: RefreshTokenDto): Promise<AuthTokensResponse> {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard, ApiThrottlerGuard)
  @SkipThrottle({ default: true, public: true, paymentCallback: true })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a refresh token (idempotent).' })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED')
  logout(
    @Body() dto: RefreshTokenDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    return this.authService.logout(dto, user);
  }
}
