import { createClient } from 'jsr:@supabase/supabase-js@2';

const headers = { 'Access-Control-Allow-Origin': 'https://starvisual.in', 'Access-Control-Allow-Headers': 'x-razorpay-signature, x-razorpay-event-id, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
function adminClient() {
  const named = Deno.env.get('SUPABASE_SECRET_KEYS');
  let key = '';
  if (named) { try { const parsed = JSON.parse(named); key = parsed.default || Object.values(parsed)[0] || ''; } catch (_) {} }
  key = key || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';
  if (!key) throw new Error('Supabase server secret is not configured.');
  return createClient(Deno.env.get('SUPABASE_URL')!, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
async function hmacHex(body: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig)).map(value => value.toString(16).padStart(2, '0')).join('');
}
function constantTimeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let db: ReturnType<typeof adminClient> | null = null;
  let eventId = '';
  try {
    const raw = await req.text();
    const signature = req.headers.get('x-razorpay-signature') || '';
    const eventSecret = String(Deno.env.get('RAZORPAY_WEBHOOK_SECRET') || '').trim();
    if (!eventSecret) throw new Error('RAZORPAY_WEBHOOK_SECRET is not configured.');
    const expected = await hmacHex(raw, eventSecret);
    if (!constantTimeEqual(expected, signature)) return json({ error: 'Invalid webhook signature.' }, 401);
    eventId = req.headers.get('x-razorpay-event-id') || '';
    if (!eventId) return json({ error: 'Missing Razorpay event ID.' }, 400);

    const event = JSON.parse(raw);
    const eventType = String(event?.event || '');
    const payment = event?.payload?.payment?.entity;
    if (!payment?.order_id || !payment?.id) return json({ received: true, ignored: true }, 200);

    db = adminClient();
    const minimalPayload = {
      payment_id: payment.id,
      provider_order_id: payment.order_id,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
    };
    const { error: insertError } = await db.from('payment_webhook_events').insert({
      provider: 'razorpay',
      event_id: eventId,
      event_type: eventType,
      payload: minimalPayload,
      processing_status: 'received',
    });
    if (insertError && insertError.code !== '23505') throw insertError;
    if (insertError?.code === '23505') {
      const { data: existing, error: existingError } = await db.from('payment_webhook_events')
        .select('processing_status').eq('provider', 'razorpay').eq('event_id', eventId).maybeSingle();
      if (existingError) throw existingError;
      if (existing?.processing_status === 'processed' || existing?.processing_status === 'ignored') {
        return json({ received: true, duplicate: true }, 200);
      }
      await db.from('payment_webhook_events').update({ processing_status: 'processing' })
        .eq('provider', 'razorpay').eq('event_id', eventId);
    } else {
      await db.from('payment_webhook_events').update({ processing_status: 'processing' })
        .eq('provider', 'razorpay').eq('event_id', eventId);
    }

    if (eventType !== 'payment.captured' && eventType !== 'order.paid') {
      await db.from('payment_webhook_events').update({ processing_status: 'ignored', processed_at: new Date().toISOString() })
        .eq('provider', 'razorpay').eq('event_id', eventId);
      return json({ received: true, ignored: true }, 200);
    }
    if (payment.status !== 'captured' || payment.currency !== 'INR') {
      await db.from('payment_webhook_events').update({ processing_status: 'ignored', processed_at: new Date().toISOString() })
        .eq('provider', 'razorpay').eq('event_id', eventId);
      return json({ received: true, ignored: true }, 200);
    }

    const { data: tx, error: txError } = await db.from('payment_transactions')
      .select('id,order_id,amount,currency,status').eq('provider', 'razorpay')
      .eq('provider_order_id', payment.order_id).maybeSingle();
    if (txError) throw txError;
    if (!tx) {
      await db.from('payment_webhook_events').update({ processing_status: 'failed' })
        .eq('provider', 'razorpay').eq('event_id', eventId);
      return json({ received: true, unmatched: true, retryable: true }, 500);
    }
    if (Number(payment.amount) !== Math.round(Number(tx.amount) * 100) || tx.currency !== 'INR') {
      throw new Error('Webhook amount or currency does not match the internal transaction.');
    }

    const { data: order, error: orderError } = await db.from('orders')
      .select('id,user_id').eq('id', tx.order_id).maybeSingle();
    if (orderError) throw orderError;
    if (!order) throw new Error('Internal order was not found.');
    const { data: items, error: itemsError } = await db.from('order_items')
      .select('item_type,course_id').eq('order_id', order.id);
    if (itemsError) throw itemsError;
    if (!items || items.length !== 1 || items[0].item_type !== 'course' || !items[0].course_id) {
      await db.from('payment_webhook_events').update({ processing_status: 'ignored', processed_at: new Date().toISOString() })
        .eq('provider', 'razorpay').eq('event_id', eventId);
      return json({ received: true, unsupportedOrderType: true }, 200);
    }

    const now = new Date().toISOString();
    const { error: updateTxError } = await db.from('payment_transactions').update({
      provider_payment_id: payment.id,
      status: 'captured',
      payment_method: payment.method || null,
      captured_at: now,
      updated_at: now,
      provider_payload: minimalPayload,
    }).eq('id', tx.id);
    if (updateTxError) throw updateTxError;
    const { error: updateOrderError } = await db.from('orders').update({
      status: 'paid', paid_at: now, updated_at: now,
    }).eq('id', order.id);
    if (updateOrderError) throw updateOrderError;
    const { error: enrollmentError } = await db.from('enrollments').upsert({
      user_id: order.user_id, course_id: items[0].course_id,
    }, { onConflict: 'user_id,course_id', ignoreDuplicates: true });
    if (enrollmentError) throw enrollmentError;

    const { error: eventUpdateError } = await db.from('payment_webhook_events').update({
      processing_status: 'processed', processed_at: now,
    }).eq('provider', 'razorpay').eq('event_id', eventId);
    if (eventUpdateError) throw eventUpdateError;
    return json({ received: true, paid: true }, 200);
  } catch (error) {
    console.error('razorpay-commerce-webhook failed', error);
    if (db && eventId) {
      await db.from('payment_webhook_events').update({ processing_status: 'failed' })
        .eq('provider', 'razorpay').eq('event_id', eventId);
    }
    return json({ received: false, error: error instanceof Error ? error.message : 'Webhook processing failed.' }, 500);
  }
});
