import { ApiProperty } from '@nestjs/swagger';

/**
 * Deliberately says nothing.
 *
 * Not the lead id (an opaque uuid the submitter can do nothing with, and one
 * more thing to enumerate), and certainly not whether the SMS was delivered —
 * the send is queued, so at the moment this is written the honest answer is
 * "we have it", which is exactly what 202 means.
 */
export class LeadAcceptedResponse {
  @ApiProperty({ example: true })
  accepted: true;
}
