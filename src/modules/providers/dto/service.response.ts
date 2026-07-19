import { ApiProperty } from '@nestjs/swagger';
import { Service } from '../entities/service.entity';

/** A provider's own view of one service — includes inactive rows (the owner sees everything; /public/* filters to active only). */
export class ServiceResponse {
  @ApiProperty() id: string;

  @ApiProperty() name: string;

  @ApiProperty() durationMin: number;

  @ApiProperty({ description: 'Always Rial, never Toman.' }) priceRial: number;

  @ApiProperty({
    description:
      'False for a soft-deactivated service; the row is never hard-deleted.',
  })
  active: boolean;

  @ApiProperty({
    description:
      'true: client prepays the full price. false: deposit only, remainder ' +
      'settled at the visit.',
  })
  isFullPrice: boolean;

  static fromEntity(service: Service): ServiceResponse {
    return {
      id: service.id,
      name: service.name,
      durationMin: service.durationMin,
      priceRial: service.priceRial,
      active: service.active,
      isFullPrice: service.isFullPrice,
    };
  }
}
