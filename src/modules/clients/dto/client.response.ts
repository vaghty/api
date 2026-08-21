import { ApiProperty } from '@nestjs/swagger';
import { Language } from '../../../common/enums';

/**
 * Response for GET/PATCH /clients/me. A flat 1:1 projection of the Client
 * entity's public fields — no relations, no computed state — which is why
 * ClientsService builds it as a plain object literal rather than a factory.
 */
export class ClientResponse {
  @ApiProperty() id: string;

  @ApiProperty() phone: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Optional display name; null until the client sets one.',
  })
  name: string | null;

  @ApiProperty({
    enum: Language,
    description:
      'Drives SMS language for this client. Independent of HTTP Accept-Language.',
  })
  preferredLang: Language;

  @ApiProperty() createdAt: Date;
}
