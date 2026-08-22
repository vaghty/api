import { ApiProperty } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Body for PATCH /providers/me/photos/order (B11).
 *
 * A FULL reorder — the list must be exactly the provider's current photo set,
 * every id present, none repeated, none foreign. Index 0 becomes the cover.
 *
 * The alternative (a partial list, or a single "move this one to here") was
 * rejected: a partial reorder that half-applies leaves a gallery in a state
 * neither the provider nor the code can describe, and the set is capped at 12
 * by uploads.maxPhotos, so sending the whole thing costs nothing. Set
 * equality turns a whole class of client bug into one 400.
 *
 * `@ArrayUnique` catches duplicates here; membership and completeness are
 * checked against the database in PhotosService, because only the database
 * knows what the provider actually owns.
 */
export class ReorderPhotosDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description:
      "Every one of the provider's photo ids, in the desired display order. Index 0 is the cover.",
  })
  @IsArray({ message: i18nValidationMessage('validation.required') })
  @ArrayUnique({ message: i18nValidationMessage('validation.arrayUnique') })
  @IsUUID('4', {
    each: true,
    message: i18nValidationMessage('validation.pattern'),
  })
  photoIds: string[];
}
