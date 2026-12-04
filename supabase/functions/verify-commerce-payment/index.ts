import { createClient } from 'jsr:@supabase/supabase-js@2';

const allowedOrigins = new Set([
  'https://starvisual.in',
  'https://www.starvisual.in',
  'http://localhost:3000',
  'http://localhost:5500',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5500',
]);
function cors(req: Request) {
  const origin = req.headers.get('Origin') || '';
  return { 'Access-Control-Allow-Origin': allowedOrigins.has(origin) ? origin : 'https://starvisual.in',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' };
}
function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
function publishableKey() {
  const named = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (named) { try { const parsed = JSON.parse(named); return parsed.default || Object.values(parsed)[0] || ''; } catch (_) {} }
  return Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '';
}
function secretKey() {
  const named = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (named) { try { const parsed = JSON.parse(named); return parsed.default || Object.values(parsed)[0] || ''; } catch (_) {} }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';
}
function adminClient() {
  const key = secretKey();
  if (!key) throw new Error('Supabase server secret is not configured.');
  return createClient(Deno.env.get('SUPABASE_URL')!, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
function userClient(req: Request) {
  return createClient(Deno.env.get('SUPABASE_URL')!, publishableKey(), {
    global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
async function hmacHex(message: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature)).map(value => value.toString(16).padStart(2, '0')).join('');
}
function constantTimeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function fulfillCourse(db: ReturnType<typeof adminClient>, orderId: string, userId: string) {
  const { data: items, error: itemError } = await db.from('order_items')
    .select('item_type,course_id').eq('order_id', orderId);
  if (itemError) throw itemError;
  if (!items || items.length !== 1 || items[0].item_type !== 'course' || !items[0].course_id) {
    throw new Error('This order type is not supported by the current fulfillment adapter.');
  }
  const { error } = await db.from('enrollments').upsert({
    user_id: userId,
    course_id: items[0].course_id,
  }, { onConflict: 'user_id,course_id', ignoreDuplicates: true });
  if (error) throw error;
}
Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, headers);
  try {
    const userDb = userClient(req);
    const { data: authData, error: authError } = await userDb.auth.getUser();
    const currentUser = authData?.user;
    if (authError || !currentUser) return json({ error: 'Authentication required' }, 401, headers);

    const body = await req.json();
    const orderId = String(body?.orderId || '');
    const providerOrderId = String(body?.razorpayOrderId || '');
    const paymentId = String(body?.razorpayPaymentId || '');
    const signature = String(body?.razorpaySignature || '');
    if (!orderId || !providerOrderId || !paymentId || !signature) {
      return json({ verified: false, error: 'Payment verification details are incomplete.' }, 400, headers);
    }

    const db = adminClient();
    const { data: order, error: orderError } = await db.from('orders').select('id,user_id,status')
      .eq('id', orderId).eq('user_id', currentUser.id).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return json({ verified: false, error: 'Order not found.' }, 404, headers);

    const { data: transaction, error: transactionError } = await db.from('payment_transactions')
      .select('id,provider_order_id,amount,currency,status')
      .eq('order_id', order.id).eq('provider', 'razorpay').eq('provider_order_id', providerOrderId).maybeSingle();
    if (transactionError) throw transactionError;
    if (!transaction) return json({ verified: false, error: 'Payment transaction not found.' }, 404, headers);

    if (order.status === 'paid' && transaction.status === 'captured') {
      await fulfillCourse(db, order.id, currentUser.id);
      return json({ verified: true, orderId: order.id, alreadyVerified: true }, 200, headers);
    }

    const keySecret = String(Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();
    if (!keySecret) throw new Error('RAZORPAY_KEY_SECRET is not configured in Supabase Edge Function Secrets.');
    const expectedSignature = await hmacHex(providerOrderId + '|' + paymentId, keySecret);
    if (!constantTimeEqual(expectedSignature, signature)) {
      return json({ verified: false, error: 'Invalid payment signature.' }, 400, headers);
    }

    const { data: settings, error: settingsError } = await db.from('asset_payment_settings')
      .select('razorpay_key_id').eq('id', 1).single();
    if (settingsError) throw settingsError;
    const keyId = String(Deno.env.get('RAZORPAY_KEY_ID') || settings?.razorpay_key_id || '').trim();
    if (!keyId) throw new Error('Razorpay Key ID is not configured.');

    const paymentResponse = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
      headers: { Authorization: 'Basic ' + btoa(keyId + ':' + keySecret) },
    });
    const payment = await paymentResponse.json();
    if (!paymentResponse.ok) return json({ verified: false, error: payment?.error?.description || 'Could not verify payment with Razorpay.' }, 502, headers);

    const expectedPaise = Math.round(Number(transaction.amount) * 100);
    if (payment.order_id !== providerOrderId || Number(payment.amount) !== expectedPaise || payment.currency !== 'INR') {
      return json({ verified: false, error: 'Payment amount, currency, or provider order does not match.' }, 400, headers);
    }
    if (payment.status !== 'captured') {
      return json({ verified: false, pendingCapture: true, error: 'Payment is not captured yet. Please wait for confirmation before retrying.' }, 409, headers);
    }

    const now = new Date().toISOString();
    const { error: txUpdateError } = await db.from('payment_transactions').update({
      provider_payment_id: payment.id,
      status: 'captured',
      payment_method: payment.method || null,
      captured_at: now,
      updated_at: now,
      provider_payload: { payment_id: payment.id, payment_status: payment.status, method: payment.method || null },
    }).eq('id', transaction.id);
    if (txUpdateError) throw txUpdateError;

    const { error: orderUpdateError } = await db.from('orders').update({
      status: 'paid', paid_at: now, updated_at: now,
    }).eq('id', order.id);
    if (orderUpdateError) throw orderUpdateError;

    await fulfillCourse(db, order.id, currentUser.id);
    return json({ verified: true, orderId: order.id }, 200, headers);
  } catch (error) {
    console.error('verify-commerce-payment failed', error);
    return json({ verified: false, error: error instanceof Error ? error.message : 'Payment verification failed.' }, 500, headers);
  }
});
