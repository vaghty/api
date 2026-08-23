import { Injectable, Inject, forwardRef } from '@nestjs/common';
import { Client } from './entities/client.entity';
import { ClientRepository } from './repositories/client.repository';
import { UpdateClientDto } from './dto/update-client.dto';
import { ClientResponse } from './dto/client.response';
import { ClientReservationResponse } from './dto/client-reservation.response';
import { ListClientReservationsQueryDto } from './dto/list-client-reservations.query';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { Paginated } from '../../common/dto/paginated.response';
import { CredibilityService } from '../credibility/credibility.service';
import { CredibilityResponse } from '../credibility/dto/credibility.response';

/**
 * The client-facing profile + reservation-history surface. Deliberately
 * thin: it composes ClientRepository (own table) and ReservationRepository
 * (owned by the reservations module) and maps their results onto response
 * DTOs — no business rules beyond "which fields changed" and "which slice of
 * the reservation history to return" live here.
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly clientRepository: ClientRepository,
    private readonly reservationRepository: ReservationRepository,
    @Inject(forwardRef(() => CredibilityService))
    private readonly credibility: CredibilityService,
  ) {}

  /**
   * The caller's own reliability record — see CredibilityResponse for why
   * this is the client's to read and not only an admin's.
   *
   * A straight delegation. The record is owned and computed by
   * CredibilityService; re-deriving any of it here would be a second
   * implementation of a rule that already has one.
   */
  getMyCredibility(clientId: string): Promise<CredibilityResponse> {
    return this.credibility.getOwnRecord(clientId);
  }

  async getMe(clientId: string): Promise<ClientResponse> {
    // clientId comes from a verified JWT `sub`, which only ever exists
    // because verifyOtp already created this row. A miss here would mean the
    // invariant was violated (e.g. the row was deleted out from under a live
    // token) — a real bug, not a client-facing 404, so it throws rather than
    // returning a DomainException.
    const client = await this.clientRepository.findById(clientId);
    if (!client) {
      throw new Error(`Client ${clientId} not found despite a valid JWT`);
    }
    return this.toResponse(client);
  }

  async updateMe(
    clientId: string,
    dto: UpdateClientDto,
  ): Promise<ClientResponse> {
    const patch: Partial<Pick<Client, 'name' | 'preferredLang'>> = {};
    if (dto.name !== undefined) {
      patch.name = dto.name;
    }
    if (dto.preferredLang !== undefined) {
      patch.preferredLang = dto.preferredLang;
    }

    // An empty body (client PATCHed {}) must not reach TypeORM's update()
    // with zero columns to set — short-circuit to a plain read instead.
    if (Object.keys(patch).length === 0) {
      return this.getMe(clientId);
    }

    const client = await this.clientRepository.updateProfile(clientId, patch);
    return this.toResponse(client);
  }

  async listReservations(
    clientId: string,
    query: ListClientReservationsQueryDto,
  ): Promise<Paginated<ClientReservationResponse>> {
    const [rows, total] = await this.reservationRepository.listForClient(
      clientId,
      { status: query.status, page: query.page, limit: query.limit },
    );
    return Paginated.of(
      rows.map((row) => ClientReservationResponse.fromEntity(row)),
      total,
      query,
    );
  }

  private toResponse(client: Client): ClientResponse {
    return {
      id: client.id,
      phone: client.phone,
      name: client.name,
      preferredLang: client.preferredLang,
      createdAt: client.createdAt,
    };
  }
}
