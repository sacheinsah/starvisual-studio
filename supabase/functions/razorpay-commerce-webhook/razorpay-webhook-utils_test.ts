import {
  extractRazorpayPayment,
  isCapturedCommerceEvent,
} from './razorpay-webhook-utils.ts';

const samplePayment = {
  id: 'pay_test123',
  entity: 'payment',
  amount: 99900,
  currency: 'INR',
  status: 'captured',
  order_id: 'order_test123',
  method: 'upi',
};

Deno.test('extracts payment entity from payment.captured payload', () => {
  const result = extractRazorpayPayment({
    event: 'payment.captured',
    contains: ['payment'],
    payload: { payment: { entity: samplePayment } },
  });
  if (!result || result.id !== 'pay_test123' || result.order_id !== 'order_test123') {
    throw new Error('Expected payment entity to be extracted.');
  }
  if (!isCapturedCommerceEvent('payment.captured', result)) {
    throw new Error('Expected captured payment event to be accepted.');
  }
});

Deno.test('extracts payment entity from order.paid payload with order entity present', () => {
  const result = extractRazorpayPayment({
    event: 'order.paid',
    contains: ['payment', 'order'],
    payload: {
      payment: { entity: samplePayment },
      order: { entity: { id: 'order_test123', status: 'paid' } },
    },
  });
  if (!result || !isCapturedCommerceEvent('order.paid', result)) {
    throw new Error('Expected order.paid payload to use its payment entity.');
  }
});

Deno.test('rejects unsupported, uncaptured, non-INR and malformed events', () => {
  const captured = extractRazorpayPayment({
    payload: { payment: { entity: samplePayment } },
  });
  if (!captured) throw new Error('Expected valid payment shape.');
  if (isCapturedCommerceEvent('payment.authorized', captured)) {
    throw new Error('Authorized event must not fulfill an order.');
  }
  if (isCapturedCommerceEvent('payment.captured', { ...captured, status: 'authorized' })) {
    throw new Error('Uncaptured payment must not fulfill an order.');
  }
  if (isCapturedCommerceEvent('payment.captured', { ...captured, currency: 'USD' })) {
    throw new Error('Non-INR payment must not fulfill an order.');
  }
  if (extractRazorpayPayment({ payload: { payment: { entity: { id: 'missing-fields' } } } })) {
    throw new Error('Malformed payment entity must be rejected.');
  }
});
