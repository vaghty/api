export interface PaymentProvider {
  createSession(input: {
    amount: number;
    reservationId: string;
    callbackUrl: string;
    description: string;
  }): Promise<{ authority: string; redirectUrl: string }>;

  verify(input: {
    authority: string;
    amount: number;
  }): Promise<{ ok: boolean; refId?: string; transient?: boolean }>;
}

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
