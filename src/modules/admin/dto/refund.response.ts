import { ApiProperty } from '@nestjs/swagger';
import { RefundRequest } from '../../payments/entities/refund-request.entity';
import { RefundRequestStatus } from '../../../common/enums';

/**
 * What POST /admin/payments/:id/refund answers with.
 *
 * The endpoint previously returned an inline object literal with no
 * `@ApiOkResponse`, so OpenAPI recorded a 201 with no schema at all and the
 * generated frontend types had nothing for it. The admin app would then have
 * had to hand-write a response interface beside the generated file — the one
 * practice `admin/CLAUDE.md` forbids outright, in the single place in the
 * product where being wrong sends real money to the wrong place.
 *
 * `status` is deliberately part of the contract. The refund is committed to
 * the ledger first and sent to the gateway second, so a 201 does NOT mean the
 * money has moved — it means the request exists and the client's wallet has
 * been debited. A UI that reports «بازگشت وجه انجام شد» off the status code
 * alone is lying on the pending path.
 */
export class RefundResponse {
  @ApiProperty() id: string;

  @ApiProperty({
    enum: RefundRequestStatus,
    description:
      'Where the request got to. `succeeded` means the gateway accepted it; `pending` means it is committed to the ledger and in flight; `failed` means the ledger movement was reversed and nothing left the platform.',
  })
  status: RefundRequestStatus;

  @ApiProperty({ description: 'What was sent back, in Rial.' })
  amountRial: number;

  static fromEntity(refund: RefundRequest): RefundResponse {
    return {
      id: refund.id,
      status: refund.status,
      amountRial: refund.amountRial,
    };
  }
}
