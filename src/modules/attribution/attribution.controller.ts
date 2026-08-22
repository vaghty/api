import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AttributionService } from './attribution.service';
import {
  AddKnownClientsDto,
  AddKnownClientsResponse,
  KnownClientResponse,
} from './dto/known-client.dto';
import { CreateDeeplinkDto, DeeplinkResponse } from './dto/deeplink.dto';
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
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * The provider's two levers for avoiding commission — and they are meant to
 * be used. Vaghty charges 10% only on clients it actually brought; a salon
 * that brings its own pays nothing, which is precisely why they have no
 * reason to book around the platform (docs/سند-مدل-درآمدی-Vaghty.md §6.1).
 *
 * Both are self-service: register the numbers you already have, and share
 * your own link. Nothing here needs an admin.
 */
@ApiTags('providers')
@ApiBearerAuth()
@Controller('providers/me')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class AttributionController {
  constructor(
    private readonly attribution: AttributionService,
    private readonly providers: ProviderRepository,
    private readonly config: ConfigService,
  ) {}

  @Get('known-clients')
  @Roles('provider')
  @ApiOperation({
    summary:
      'Clients you have registered as your own. Bookings from them carry no commission.',
  })
  @ApiPaginatedResponse(KnownClientResponse)
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async list(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<KnownClientResponse>> {
    const [rows, total] = await this.attribution.listKnownClients(
      user.sub,
      query.page,
      query.limit,
    );
    return Paginated.of(
      rows.map((row) => KnownClientResponse.fromEntity(row)),
      total,
      query,
    );
  }

  @Post('known-clients')
  @Roles('provider')
  @ApiOperation({
    summary:
      'Register existing clients so their bookings are exempt from commission.',
    description:
      'Only exempts bookings made AFTER registration — adding a number later ' +
      'never retroactively waives commission on a booking already taken.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'VALIDATION_ERROR')
  add(
    @CurrentUser() user: JwtPayload,
    @Body() dto: AddKnownClientsDto,
  ): Promise<AddKnownClientsResponse> {
    return this.attribution.addKnownClients(user.sub, dto.clients);
  }

  @Delete('known-clients/:id')
  @Roles('provider')
  @ApiOperation({
    summary: 'Stop treating a number as an existing client of yours.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND')
  async remove(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const revoked = await this.attribution.revokeKnownClient(user.sub, id);
    if (!revoked) {
      throw new DomainException('NOT_FOUND');
    }
  }

  @Get('deeplinks')
  @Roles('provider')
  @ApiOperation({ summary: 'Your shareable 0%-commission booking links.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async listLinks(
    @CurrentUser() user: JwtPayload,
  ): Promise<DeeplinkResponse[]> {
    const [links, username] = await Promise.all([
      this.attribution.listDeeplinks(user.sub),
      this.usernameOf(user.sub),
    ]);
    return links.map((link) =>
      DeeplinkResponse.fromEntity(link, this.appOrigin(), username),
    );
  }

  @Post('deeplinks')
  @Roles('provider')
  @ApiOperation({
    summary:
      'Create a new shareable link. Bookings through it are commission-free.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'VALIDATION_ERROR')
  async createLink(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateDeeplinkDto,
  ): Promise<DeeplinkResponse> {
    const [link, username] = await Promise.all([
      this.attribution.createDeeplink(user.sub, dto.label),
      this.usernameOf(user.sub),
    ]);
    return DeeplinkResponse.fromEntity(link, this.appOrigin(), username);
  }

  @Delete('deeplinks/:id')
  @Roles('provider')
  @ApiOperation({
    summary:
      'Revoke a link. Already-taken bookings keep their attribution; new ones stop being exempt.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND')
  async revokeLink(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const revoked = await this.attribution.revokeDeeplink(user.sub, id);
    if (!revoked) {
      throw new DomainException('NOT_FOUND');
    }
  }

  /**
   * The BOOKING SITE's origin — not this API's.
   *
   * A deeplink is `${origin}/${username}?ref=…`: a URL a provider pastes into
   * an Instagram bio for clients to tap. It was built from
   * `uploads.publicBaseUrl`, which is where photos are served from and, in
   * every deployment, this API. So every 0%-commission link a provider shared
   * pointed at a host with no such route — the whole commission-fairness
   * feature failing at its last step, in a string that is perfectly
   * well-formed and therefore passes every test that checks its shape.
   *
   * `frontend.appOrigin` is the key that means what this needs, and its own
   * definition is commented with this exact `${appOrigin}/${username}`
   * construction. It also strips trailing slashes, which the uploads key does
   * not.
   */
  private appOrigin(): string {
    return this.config.getOrThrow<string>('frontend.appOrigin');
  }

  private async usernameOf(providerId: string): Promise<string> {
    const provider = await this.providers.findById(providerId);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    return provider.username;
  }
}
