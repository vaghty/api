import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { DataSource, EntityManager } from 'typeorm';
import { OtpService } from './otp.service';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { OtpRequestResponse } from './dto/otp-request.response';
import {
  AuthTokensResponse,
  VerifyOtpResponse,
} from './dto/auth-session.response';
import { RefreshToken } from './entities/refresh-token.entity';
import { RefreshTokenRepository } from './repositories/refresh-token.repository';
import { ClientRepository } from '../clients/repositories/client.repository';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ServiceRepository } from '../providers/repositories/service.repository';
import { WorkingHoursRepository } from '../providers/repositories/working-hours.repository';
import { AdminRepository } from '../admin/repositories/admin.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { AuthSubjectType, Language, OtpPurpose } from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import {
  generateRefreshToken,
  hashWithPepper,
} from '../../common/utils/crypto.util';
import { normalizeIranPhone } from '../../common/utils/phone.util';
import { parseDurationToMs } from '../../common/utils/duration.util';

/**
 * The role a caller identifies as ('client'|'provider'|'admin') is the same
 * string across three concepts, so these fixed maps translate between them once
 * — the request role, the OTP purpose it scopes codes to, and the JWT role
 * claim. A Record keyed on the enum makes adding a fourth role a compile error
 * until every map is updated, and sidesteps the string-enum → string-literal
 * assignability friction TypeScript would otherwise force at each call site.
 */
const PURPOSE_BY_ROLE: Record<AuthSubjectType, OtpPurpose> = {
  [AuthSubjectType.CLIENT]: OtpPurpose.CLIENT_LOGIN,
  [AuthSubjectType.PROVIDER]: OtpPurpose.PROVIDER_LOGIN,
  [AuthSubjectType.ADMIN]: OtpPurpose.ADMIN_LOGIN,
};

const JWT_ROLE_BY_SUBJECT: Record<AuthSubjectType, JwtPayload['role']> = {
  [AuthSubjectType.CLIENT]: 'client',
  [AuthSubjectType.PROVIDER]: 'provider',
  [AuthSubjectType.ADMIN]: 'admin',
};

/** The minimal shape the session/JWT layer needs from any subject row. */
interface SubjectIdentity {
  id: string;
  phone: string;
}

/**
 * Orchestrates the passwordless auth flow end to end: it wires OtpService (code
 * lifecycle), the subject repositories (find-or-create on first verification),
 * NotificationsService (SMS delivery), and JWT/refresh-token issuance together.
 * It holds the session rules — access-token signing, refresh-token rotation,
 * and the reuse-detection "family kill" — while deferring all code mechanics to
 * OtpService and all persistence to repositories (this class never touches
 * TypeORM except to open a transaction, which is orchestration, not querying).
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly otpService: OtpService,
    private readonly refreshTokenRepository: RefreshTokenRepository,
    private readonly clientRepository: ClientRepository,
    private readonly providerRepository: ProviderRepository,
    private readonly serviceRepository: ServiceRepository,
    private readonly workingHoursRepository: WorkingHoursRepository,
    private readonly adminRepository: AdminRepository,
    private readonly notificationsService: NotificationsService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Sends an OTP for (phone, role). The response is identical whether or not the
   * phone maps to an account — no enumeration. For role=admin specifically, an
   * unknown phone returns the same success shape WITHOUT issuing or sending a
   * code, so the endpoint can't be used to discover which numbers are admins.
   */
  async requestOtp(
    dto: RequestOtpDto,
    lang: string,
  ): Promise<OtpRequestResponse> {
    const phone = normalizeIranPhone(dto.phone);
    const purpose = PURPOSE_BY_ROLE[dto.role];

    // Admin no-oracle gate: silently succeed for a non-admin phone rather than
    // reveal (via a different response or a delivered SMS) who is an admin.
    if (dto.role === AuthSubjectType.ADMIN) {
      const admin = await this.adminRepository.findActiveByPhone(phone);
      if (!admin) {
        return {
          expiresInSeconds: this.config.getOrThrow<number>('otp.ttlSeconds'),
        };
      }
    }

    const { code, expiresInSeconds } = await this.otpService.issue(
      phone,
      purpose,
    );
    await this.notificationsService.sendOtp(phone, code, lang);
    return { expiresInSeconds };
  }

  /**
   * Verifies the code, then find-or-creates the subject and issues a session.
   * Client/Provider rows are born here on first verification — a provider
   * starts 'pending' (entity default) and stays invisible on /public/* until an
   * admin approves it. The request's resolved language becomes the new row's
   * initial preferredLang (the SMS language column). Subject creation and
   * refresh-token insertion share one transaction so a crash can't leave a
   * user with an account but no session, or vice versa.
   */
  async verifyOtp(dto: VerifyOtpDto, lang: string): Promise<VerifyOtpResponse> {
    const phone = normalizeIranPhone(dto.phone);
    const purpose = PURPOSE_BY_ROLE[dto.role];
    const subjectType = dto.role;

    await this.otpService.verify(phone, purpose, dto.code);

    const { subject, tokens } = await this.dataSource.transaction(
      async (em) => {
        const subject = await this.findOrCreateSubject(
          subjectType,
          phone,
          this.langToEnum(lang),
          em,
        );
        const tokens = await this.issueSession(
          subjectType,
          subject.id,
          subject.phone,
          em,
        );
        return { subject, tokens };
      },
    );

    // Derived onboarding hint — read after commit; it's advisory, not part of
    // the atomic session write.
    const profileComplete = await this.computeProfileComplete(
      subjectType,
      subject.id,
    );

    return { ...tokens, profileComplete, role: subjectType };
  }

  /**
   * Rotates a refresh token: the presented token is revoked and a brand-new
   * pair issued, atomically. Presenting an already-revoked token means someone
   * replayed one that was rotated away — the classic stolen-token signal — so
   * every token in that subject's family is revoked and the request rejected.
   */
  async refresh(dto: RefreshTokenDto): Promise<AuthTokensResponse> {
    const tokenHash = hashWithPepper(dto.refreshToken);
    // findByHash (not findValidByHash) so a revoked row is still visible — that
    // is exactly the row reuse-detection needs to see.
    const row = await this.refreshTokenRepository.findByHash(tokenHash);
    if (!row) {
      throw new DomainException('REFRESH_TOKEN_INVALID');
    }

    if (row.revokedAt !== null) {
      // Reuse of a rotated token → assume compromise, kill the whole family.
      await this.refreshTokenRepository.revokeAllForSubject(
        row.subjectType,
        this.subjectIdOf(row),
      );
      throw new DomainException('REFRESH_TOKEN_INVALID');
    }

    if (row.expiresAt.getTime() <= Date.now()) {
      throw new DomainException('REFRESH_TOKEN_INVALID');
    }

    const subjectId = this.subjectIdOf(row);
    const subject = await this.loadSubject(row.subjectType, subjectId);
    if (!subject) {
      // The account was deleted out from under a still-live token.
      throw new DomainException('REFRESH_TOKEN_INVALID');
    }

    return this.dataSource.transaction(async (em) => {
      await this.refreshTokenRepository.revoke(row.id, em);
      return this.issueSession(row.subjectType, subjectId, subject.phone, em);
    });
  }

  /**
   * Revokes the presented refresh token if it belongs to the caller. Idempotent
   * and silent: an unknown or someone-else's token is a no-op rather than an
   * error, so logout never doubles as an existence probe. The access token
   * isn't touched — it simply expires on its short TTL.
   */
  async logout(dto: RefreshTokenDto, user: JwtPayload): Promise<void> {
    const row = await this.refreshTokenRepository.findByHash(
      hashWithPepper(dto.refreshToken),
    );
    if (row && this.subjectIdOf(row) === user.sub) {
      await this.refreshTokenRepository.revoke(row.id);
    }
  }

  // --- session issuance ------------------------------------------------------

  /**
   * Signs the access JWT and mints a rotated refresh token in one place. The
   * access token's secret/TTL come from the global JwtModule config; the
   * refresh token is opaque random bytes whose peppered hash — never the raw
   * value — is persisted, and whose lifetime is derived from JWT_REFRESH_TTL.
   * The raw refresh token is returned to the caller exactly once.
   */
  private async issueSession(
    subjectType: AuthSubjectType,
    subjectId: string,
    phone: string,
    em: EntityManager,
  ): Promise<AuthTokensResponse> {
    const payload: JwtPayload = {
      sub: subjectId,
      role: JWT_ROLE_BY_SUBJECT[subjectType],
      phone,
    };
    const accessToken = this.jwtService.sign(payload);

    const rawRefreshToken = generateRefreshToken();
    const ttlMs = parseDurationToMs(this.config.getOrThrow('jwt.refreshTtl'));
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.refreshTokenRepository.insertFor(
      subjectType,
      subjectId,
      hashWithPepper(rawRefreshToken),
      expiresAt,
      em,
    );

    return { accessToken, refreshToken: rawRefreshToken };
  }

  // --- subject resolution ----------------------------------------------------

  /**
   * Returns the existing subject for this phone, or creates it (client/provider
   * only) on first verification. Admins are never created here — an admin must
   * already exist and be active; reaching this branch with an unknown admin
   * phone is unreachable in practice (no code was ever sent) but is rejected
   * defensively rather than silently minting an admin session.
   */
  private async findOrCreateSubject(
    subjectType: AuthSubjectType,
    phone: string,
    lang: Language,
    em: EntityManager,
  ): Promise<SubjectIdentity> {
    switch (subjectType) {
      case AuthSubjectType.CLIENT: {
        const existing = await this.clientRepository.findByPhone(phone);
        return (
          existing ?? this.clientRepository.createVerified(phone, lang, em)
        );
      }
      case AuthSubjectType.PROVIDER: {
        const existing = await this.providerRepository.findByPhone(phone);
        return (
          existing ?? this.providerRepository.createVerified(phone, lang, em)
        );
      }
      case AuthSubjectType.ADMIN: {
        const admin = await this.adminRepository.findActiveByPhone(phone);
        if (!admin) {
          throw new DomainException('UNAUTHORIZED');
        }
        return admin;
      }
    }
  }

  /** Loads a subject by id for its phone (needed to re-sign on refresh). */
  private async loadSubject(
    subjectType: AuthSubjectType,
    subjectId: string,
  ): Promise<SubjectIdentity | null> {
    switch (subjectType) {
      case AuthSubjectType.CLIENT:
        return this.clientRepository.findById(subjectId);
      case AuthSubjectType.PROVIDER:
        return this.providerRepository.findById(subjectId);
      case AuthSubjectType.ADMIN:
        return this.adminRepository.findById(subjectId);
    }
  }

  /**
   * The subject id for a refresh-token row: exactly one of the three FK columns
   * is populated (the entity's CHECK guarantees it). A null in the expected
   * column means a corrupt row — treated as an invalid session rather than
   * trusted with a non-null assertion.
   */
  private subjectIdOf(row: RefreshToken): string {
    const id =
      row.subjectType === AuthSubjectType.CLIENT
        ? row.clientId
        : row.subjectType === AuthSubjectType.PROVIDER
          ? row.providerId
          : row.adminId;
    if (!id) {
      throw new DomainException('REFRESH_TOKEN_INVALID');
    }
    return id;
  }

  // --- derived state ---------------------------------------------------------

  /**
   * Whether the frontend should skip onboarding. Clients and admins have none,
   * so they are always complete. A provider is complete only once it has at
   * least one active service AND at least one working-hours row — the two
   * things that make it actually bookable. (displayName/username always exist
   * as signup placeholders, so they carry no completion signal.)
   */
  private async computeProfileComplete(
    subjectType: AuthSubjectType,
    subjectId: string,
  ): Promise<boolean> {
    if (subjectType !== AuthSubjectType.PROVIDER) {
      return true;
    }
    const [serviceCount, workingHoursCount] = await Promise.all([
      this.serviceRepository.countActiveByProvider(subjectId),
      this.workingHoursRepository.countByProvider(subjectId),
    ]);
    return serviceCount > 0 && workingHoursCount > 0;
  }

  /** Request language string → the stored preferredLang enum (fa is the fallback). */
  private langToEnum(lang: string): Language {
    return lang === 'en' ? Language.EN : Language.FA;
  }
}
