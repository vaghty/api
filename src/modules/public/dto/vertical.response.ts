import { ApiProperty } from '@nestjs/swagger';
import { Vertical } from '../../verticals/entities/vertical.entity';

/**
 * One vertical in the public taxonomy (D4-T10).
 *
 * The whole point of this endpoint is that the list is DATA. A frontend that
 * hard-codes four categories has to ship a release to open a fifth market;
 * one that reads this does not. So the response carries everything a picker
 * or a discovery page needs to render an unknown vertical it has never seen —
 * both names, an ordering, a default duration, and an icon KEY (not an asset)
 * that the client maps to its own icon set with a generic fallback.
 */
export class VerticalResponse {
  @ApiProperty({ description: 'Stable identifier. This is what `?vertical=` takes.' })
  slug: string;

  @ApiProperty() nameEn: string;

  @ApiProperty() nameFa: string;

  @ApiProperty({
    description:
      'Sensible starting duration for a new service in this vertical, in ' +
      'minutes. A tattoo session and a beard trim are not the same default, ' +
      'and that difference belongs in the row, not in a branch.',
  })
  defaultDurationMin: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'An icon NAME the client looks up in its own set — never a URL. ' +
      'Always render a fallback: a slug this client has never seen is the ' +
      'expected case, not an error.',
  })
  iconName: string | null;

  @ApiProperty() sortOrder: number;

  static fromEntity(vertical: Vertical): VerticalResponse {
    return {
      slug: vertical.slug,
      nameEn: vertical.nameEn,
      nameFa: vertical.nameFa,
      defaultDurationMin: vertical.defaultDurationMin,
      iconName: vertical.iconName,
      sortOrder: vertical.sortOrder,
    };
  }
}
