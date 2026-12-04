export interface RazorpayPaymentEntity {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string | null;
}

export function extractRazorpayPayment(event: unknown): RazorpayPaymentEntity | null {
  if (!event || typeof event !== 'object') return null;
  const payload = (event as { payload?: { payment?: { entity?: unknown } } }).payload;
  const entity = payload?.payment?.entity;
  if (!entity || typeof entity !== 'object') return null;

  const payment = entity as Record<string, unknown>;
  if (
    typeof payment.id !== 'string' ||
    typeof payment.order_id !== 'string' ||
    typeof payment.amount !== 'number' ||
    typeof payment.currency !== 'string' ||
    typeof payment.status !== 'string'
  ) return null;

  return {
    id: payment.id,
    order_id: payment.order_id,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    method: typeof payment.method === 'string' ? payment.method : null,
  };
}

export function isCapturedCommerceEvent(
  eventType: string,
  payment: RazorpayPaymentEntity,
): boolean {
  return (
    (eventType === 'payment.captured' || eventType === 'order.paid') &&
    payment.status === 'captured' &&
    payment.currency === 'INR' &&
    payment.id.length > 0 &&
    payment.order_id.length > 0 &&
    Number.isSafeInteger(payment.amount) &&
    payment.amount > 0
  );
}
