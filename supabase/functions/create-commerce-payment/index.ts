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
  return {
    'Access-Control-Allow-Origin': allowedOrigins.has(origin) ? origin : 'https://starvisual.in',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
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
function configuredKeyId(dbKeyId: string) {
  return String(Deno.env.get('RAZORPAY_KEY_ID') || dbKeyId || '').trim();
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, headers);

  let db: ReturnType<typeof adminClient> | null = null;
  let localOrderId = '';
  try {
    const userDb = userClient(req);
    const { data: authData, error: authError } = await userDb.auth.getUser();
    const currentUser = authData?.user;
    if (authError || !currentUser) return json({ error: 'Authentication required' }, 401, headers);

    const body = await req.json();
    if (String(body?.itemType || 'course') !== 'course') {
      return json({ error: 'This checkout endpoint currently supports course purchases only.' }, 400, headers);
    }
    const courseId = Number(body?.itemId);
    if (!Number.isSafeInteger(courseId) || courseId <= 0) return json({ error: 'A valid course ID is required.' }, 400, headers);

    db = adminClient();
    const { data: course, error: courseError } = await db.from('courses')
      .select('id,title,price_inr,price,published')
      .eq('id', courseId).eq('published', true).maybeSingle();
    if (courseError) throw courseError;
    if (!course) return json({ error: 'Published course not found.' }, 404, headers);

    const amountInr = Number(course.price_inr || course.price || 0);
    if (!Number.isFinite(amountInr) || amountInr <= 0) {
      return json({ error: 'This course is free. Use the free-enrollment endpoint.' }, 409, headers);
    }
    if (Math.round(amountInr * 100) <= 0 || Math.abs(amountInr * 100 - Math.round(amountInr * 100)) > 0.0001) {
      return json({ error: 'Course price must be a valid INR amount with at most two decimal places.' }, 400, headers);
    }

    const { data: enrollment, error: enrollmentError } = await db.from('enrollments')
      .select('id').eq('user_id', currentUser.id).eq('course_id', courseId).maybeSingle();
    if (enrollmentError) throw enrollmentError;
    if (enrollment) return json({ alreadyEnrolled: true }, 200, headers);

    const { data: settings, error: settingsError } = await db.from('asset_payment_settings')
      .select('payment_provider,provider_enabled,razorpay_key_id,mode').eq('id', 1).single();
    if (settingsError) throw settingsError;
    const keyId = configuredKeyId(String(settings?.razorpay_key_id || ''));
    const keySecret = String(Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();
    const mode = String(settings?.mode || 'test').toLowerCase();
    if (settings.payment_provider !== 'razorpay' || !settings.provider_enabled || !keyId || !keySecret) {
      return json({ error: 'Online payments are not enabled. Please contact Star Visuals.' }, 409, headers);
    }
    if (mode === 'test' && !keyId.startsWith('rzp_test_')) throw new Error('Razorpay Test mode requires a matching rzp_test_ Key ID.');
    if (mode === 'live' && !keyId.startsWith('rzp_live_')) throw new Error('Razorpay Live mode requires a matching rzp_live_ Key ID.');

    localOrderId = crypto.randomUUID();
    const orderNumber = 'SV-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomUUID().slice(0, 6).toUpperCase();
    const { error: orderInsertError } = await db.from('orders').insert({
      id: localOrderId,
      user_id: currentUser.id,
      order_number: orderNumber,
      currency: 'INR',
      subtotal: amountInr,
      discount_amount: 0,
      tax_amount: 0,
      total_amount: amountInr,
      status: 'pending_payment',
    });
    if (orderInsertError) throw orderInsertError;

    const { error: itemInsertError } = await db.from('order_items').insert({
      order_id: localOrderId,
      item_type: 'course',
      course_id: course.id,
      title_snapshot: course.title || 'Star Visuals course',
      description_snapshot: 'Course enrollment',
      quantity: 1,
      unit_price: amountInr,
      line_total: amountInr,
    });
    if (itemInsertError) throw itemInsertError;

    const amountPaise = Math.round(amountInr * 100);
    const receipt = 'sv_' + localOrderId.replaceAll('-', '').slice(0, 24);
    const razorResponse = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + btoa(keyId + ':' + keySecret),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        partial_payment: false,
        notes: { star_visuals_order_id: localOrderId, item_type: 'course', course_id: String(course.id), user_id: currentUser.id },
      }),
    });
    const razorOrder = await razorResponse.json();
    if (!razorResponse.ok || !razorOrder?.id) {
      await db.from('orders').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', localOrderId);
      console.error('Razorpay order creation failed', { status: razorResponse.status, error: razorOrder?.error });
      return json({ error: razorOrder?.error?.description || 'Could not start payment. Please try again.' }, 502, headers);
    }

    const { error: transactionError } = await db.from('payment_transactions').insert({
      order_id: localOrderId,
      provider: 'razorpay',
      provider_order_id: razorOrder.id,
      amount: amountInr,
      currency: 'INR',
      status: 'created',
      provider_payload: { receipt: razorOrder.receipt || receipt, provider_status: razorOrder.status || 'created' },
    });
    if (transactionError) {
      await db.from('orders').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', localOrderId);
      throw transactionError;
    }

    return json({
      alreadyEnrolled: false,
      orderId: localOrderId,
      orderNumber,
      providerOrderId: razorOrder.id,
      amount: amountPaise,
      currency: 'INR',
      keyId,
      email: currentUser.email || '',
      courseTitle: course.title || 'Star Visuals course',
    }, 200, headers);
  } catch (error) {
    if (db && localOrderId) {
      await db.from('orders').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', localOrderId);
    }
    console.error('create-commerce-payment failed', error);
    return json({ error: error instanceof Error ? error.message : 'Unable to create payment.' }, 500, headers);
  }
});
