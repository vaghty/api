import { ApiProperty } from '@nestjs/swagger';

export class CalendarFeedResponse {
  @ApiProperty({ description: 'False until the provider creates a feed.' })
  enabled: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'https:// form — for pasting into a desktop calendar or copying.',
  })
  url: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'webcal:// form. Tapping this on a phone opens the calendar app with a ' +
      'subscribe prompt, instead of downloading a file the provider then has ' +
      'to locate.',
  })
  webcalUrl: string | null;
}
