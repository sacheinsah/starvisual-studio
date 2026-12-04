import { createClient } from 'jsr:@supabase/supabase-js@2';
import { extractRazorpayPayment, isCapturedCommerceEvent } from './razorpay-webhook-utils.ts';

const headers = {
  'Access-Control-Allow-Origin': 'https://starvisual.in',
  'Access-Control-Allow-Headers': 'x-razorpay-signature, x-razorpay-event-id, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function adminClient() {
  const named = Deno.env.get('SUPABASE_SECRET_KEYS');
  let key = '';
  if (named) {
    try {
      const parsed = JSON.parse(named);
      key = parsed.default || Object.values(parsed)[0] || '';
    } catch (_) {}
  }
  key = key || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';
  if (!key) throw new Error('Supabase server secret is not configured.');
  return createClient(Deno.env.get('SUPABASE_URL')!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function hmacHex(body: string, secret: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(signature))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

async function updateEventStatus(
  db: ReturnType<typeof adminClient>,
  eventId: string,
  values: Record<string, unknown>,
) {
  const { error } = await db.from('payment_webhook_events').update(values)
    .eq('provider', 'razorpay').eq('event_id', eventId);
  if (error) throw error;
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
    if (!constantTimeEqual(expected, signature)) {
      return json({ error: 'Invalid webhook signature.' }, 401);
    }

    eventId = req.headers.get('x-razorpay-event-id') || '';
    if (!eventId) return json({ error: 'Missing Razorpay event ID.' }, 400);

    const event = JSON.parse(raw);
    const eventType = String(event?.event || '');
    const payment = extractRazorpayPayment(event);
    if (!payment) return json({ received: true, ignored: true }, 200);

    db = adminClient();
    const now = new Date().toISOString();
    const minimalPayload = {
      payment_id: payment.id,
      provider_order_id: payment.order_id,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
    };

    // Claim a new event at insert time. For retries, use a conditional update so
    // two deliveries of the same event cannot both become active processors.
    const { error: insertError } = await db.from('payment_webhook_events').insert({
      provider: 'razorpay',
      event_id: eventId,
      event_type: eventType,
      payload: minimalPayload,
      processing_status: 'processing',
    });

    if (insertError && insertError.code !== '23505') throw insertError;
    if (insertError?.code === '23505') {
      const { data: existing, error: existingError } = await db.from('payment_webhook_events')
        .select('processing_status,received_at')
        .eq('provider', 'razorpay')
        .eq('event_id', eventId)
        .maybeSingle();
      if (existingError) throw existingError;

      if (existing?.processing_status === 'processed' || existing?.processing_status === 'ignored') {
        return json({ received: true, duplicate: true }, 200);
      }

      const staleBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      if (
        existing?.processing_status === 'processing' &&
        existing.received_at &&
        new Date(existing.received_at).getTime() > Date.now() - 5 * 60 * 1000
      ) {
        return json({ received: true, inProgress: true }, 200);
      }

      let claim = db.from('payment_webhook_events').update({
        processing_status: 'processing',
        received_at: now,
        processed_at: null,
        payload: minimalPayload,
        event_type: eventType,
      }).eq('provider', 'razorpay').eq('event_id', eventId)
        .eq('processing_status', existing?.processing_status || 'failed');
      if (existing?.processing_status === 'processing') claim = claim.lt('received_at', staleBefore);
      const { data: claimed, error: claimError } = await claim.select('id').maybeSingle();
      if (claimError) throw claimError;
      if (!claimed) return json({ received: true, inProgress: true }, 200);
    }

    if (!isCapturedCommerceEvent(eventType, payment)) {
      await updateEventStatus(db, eventId, {
        processing_status: 'ignored',
        processed_at: new Date().toISOString(),
      });
      return json({ received: true, ignored: true }, 200);
    }

    const { data: transaction, error: transactionError } = await db.from('payment_transactions')
      .select('id,order_id,amount,currency')
      .eq('provider', 'razorpay')
      .eq('provider_order_id', payment.order_id)
      .maybeSingle();
    if (transactionError) throw transactionError;
    if (!transaction) {
      await updateEventStatus(db, eventId, { processing_status: 'failed' });
      return json({ received: true, unmatched: true, retryable: true }, 500);
    }

    if (
      Number(payment.amount) !== Math.round(Number(transaction.amount) * 100) ||
      transaction.currency !== 'INR'
    ) {
      throw new Error('Webhook amount or currency does not match the internal transaction.');
    }

    const { data: order, error: orderError } = await db.from('orders')
      .select('id,user_id')
      .eq('id', transaction.order_id)
      .maybeSingle();
    if (orderError) throw orderError;
    if (!order) throw new Error('Internal order was not found.');

    const { data: items, error: itemsError } = await db.from('order_items')
      .select('item_type,course_id,project_request_id,service_quote_id,service_package_id')
      .eq('order_id', order.id);
    if (itemsError) throw itemsError;
    if (!items || items.length !== 1) {
      await updateEventStatus(db, eventId, {
        processing_status: 'ignored',
        processed_at: new Date().toISOString(),
      });
      return json({ received: true, unsupportedOrderType: true }, 200);
    }
    const item = items[0];
    if (item.item_type === 'course' && !item.course_id) throw new Error('Course order item is missing its course ID.');
    if (item.item_type === 'service' && !item.project_request_id) throw new Error('Service order item is missing its project request ID.');
    if (item.item_type !== 'course' && item.item_type !== 'service') {
      await updateEventStatus(db, eventId, {
        processing_status: 'ignored',
        processed_at: new Date().toISOString(),
      });
      return json({ received: true, unsupportedOrderType: true }, 200);
    }

    const processedAt = new Date().toISOString();
    const { error: updateTransactionError } = await db.from('payment_transactions').update({
      provider_payment_id: payment.id,
      status: 'captured',
      payment_method: payment.method || null,
      captured_at: processedAt,
      updated_at: processedAt,
      provider_payload: minimalPayload,
    }).eq('id', transaction.id);
    if (updateTransactionError) throw updateTransactionError;

    const { error: updateOrderError } = await db.from('orders').update({
      status: 'paid',
      paid_at: processedAt,
      updated_at: processedAt,
    }).eq('id', order.id);
    if (updateOrderError) throw updateOrderError;

    if (item.item_type === 'course') {
      const { error: enrollmentError } = await db.from('enrollments').upsert({
        user_id: order.user_id,
        course_id: item.course_id,
      }, { onConflict: 'user_id,course_id', ignoreDuplicates: true });
      if (enrollmentError) throw enrollmentError;
    } else {
      const { data: request, error: requestError } = await db.from('project_requests')
        .select('id,user_id,deadline')
        .eq('id', item.project_request_id)
        .maybeSingle();
      if (requestError) throw requestError;
      if (!request || request.user_id !== order.user_id) throw new Error('Service request owner does not match the order.');
      let revisionLimit = 1;
      if (item.service_quote_id) {
        const { data: quoteRow, error: quoteReadError } = await db.from('service_quotes')
          .select('revision_limit').eq('id', item.service_quote_id).maybeSingle();
        if (quoteReadError) throw quoteReadError;
        revisionLimit = Math.max(0, Number(quoteRow?.revision_limit ?? 1));
        const { error: quoteError } = await db.from('service_quotes').update({
          status: 'accepted',
          responded_at: processedAt,
          updated_at: processedAt,
        }).eq('id', item.service_quote_id).eq('project_request_id', request.id);
        if (quoteError) throw quoteError;
      }
      if (!item.service_quote_id && item.service_package_id) {
        const { data: packageRow, error: packageError } = await db.from('service_packages')
          .select('included_revisions').eq('id', item.service_package_id).maybeSingle();
        if (packageError) throw packageError;
        revisionLimit = Math.max(0, Number(packageRow?.included_revisions ?? 1));
      }
      const { error: requestUpdateError } = await db.from('project_requests').update({
        status: 'APPROVED',
        updated_at: processedAt,
      }).eq('id', request.id).eq('user_id', order.user_id);
      if (requestUpdateError) throw requestUpdateError;
      const { error: projectError } = await db.from('service_projects').upsert({
        project_request_id: request.id,
        order_id: order.id,
        user_id: order.user_id,
        status: 'queued',
        revision_limit: revisionLimit,
        deadline: request.deadline ? new Date(request.deadline + 'T23:59:59').toISOString() : null,
        updated_at: processedAt,
      }, { onConflict: 'project_request_id' });
      if (projectError) throw projectError;
    }

    await updateEventStatus(db, eventId, {
      processing_status: 'processed',
      processed_at: processedAt,
    });
    return json({ received: true, paid: true }, 200);
  } catch (error) {
    console.error('razorpay-commerce-webhook failed', error);
    if (db && eventId) {
      try {
        await updateEventStatus(db, eventId, { processing_status: 'failed' });
      } catch (statusError) {
        console.error('Could not mark Razorpay webhook event as failed', statusError);
      }
    }
    return json({
      received: false,
      error: error instanceof Error ? error.message : 'Webhook processing failed.',
    }, 500);
  }
});
