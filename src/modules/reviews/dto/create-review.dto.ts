import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class CreateReviewDto {
  @ApiProperty({
    example: 5,
    minimum: 1,
    maximum: 5,
    description: 'Stars, 1–5. Also constrained by a CHECK in the database.',
  })
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(1, { message: i18nValidationMessage('validation.min') })
  @Max(5, { message: i18nValidationMessage('validation.max') })
  rating: number;

  @ApiPropertyOptional({
    example: 'اصلاح خیلی تمیز بود، حتماً دوباره می‌آم.',
    maxLength: 500,
    description:
      'Optional free text. Capped at 500 characters — long enough for a real ' +
      'opinion, short enough that a profile page stays scannable.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(500, { message: i18nValidationMessage('validation.maxLength') })
  comment?: string;
}
