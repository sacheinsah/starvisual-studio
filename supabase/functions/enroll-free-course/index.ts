import { createClient } from 'jsr:@supabase/supabase-js@2';

const allowedOrigins = new Set(['https://starvisual.in','https://www.starvisual.in','http://localhost:3000','http://localhost:5500','http://127.0.0.1:3000','http://127.0.0.1:5500']);
function cors(req: Request) {
  const origin = req.headers.get('Origin') || '';
  return { 'Access-Control-Allow-Origin': allowedOrigins.has(origin) ? origin : 'https://starvisual.in',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' };
}
function publishableKey() {
  const named = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (named) { try { const p = JSON.parse(named); return p.default || Object.values(p)[0] || ''; } catch (_) {} }
  return Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '';
}
function secretKey() {
  const named = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (named) { try { const p = JSON.parse(named); return p.default || Object.values(p)[0] || ''; } catch (_) {} }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';
}
function json(data: unknown, status = 200, headers: Record<string,string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, headers);
  try {
    const userDb = createClient(Deno.env.get('SUPABASE_URL')!, publishableKey(), {
      global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await userDb.auth.getUser();
    const currentUser = authData?.user;
    if (authError || !currentUser) return json({ error: 'Authentication required' }, 401, headers);
    const body = await req.json();
    const courseId = Number(body?.courseId);
    if (!Number.isSafeInteger(courseId) || courseId <= 0) return json({ error: 'A valid course ID is required.' }, 400, headers);

    const serviceKey = secretKey();
    if (!serviceKey) throw new Error('Supabase server secret is not configured.');
    const db = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: course, error: courseError } = await db.from('courses')
      .select('id,price_inr,price,published').eq('id', courseId).eq('published', true).maybeSingle();
    if (courseError) throw courseError;
    if (!course) return json({ error: 'Published course not found.' }, 404, headers);
    const amount = Number(course.price_inr || course.price || 0);
    if (!Number.isFinite(amount) || amount < 0) return json({ error: 'This course has an invalid price.' }, 400, headers);
    if (amount > 0) return json({ error: 'This course requires payment.' }, 409, headers);

    const { error: enrollmentError } = await db.from('enrollments').upsert({
      user_id: currentUser.id, course_id: course.id,
    }, { onConflict: 'user_id,course_id', ignoreDuplicates: true });
    if (enrollmentError) throw enrollmentError;
    return json({ enrolled: true, courseId: course.id }, 200, headers);
  } catch (error) {
    console.error('enroll-free-course failed', error);
    return json({ error: error instanceof Error ? error.message : 'Unable to enroll in this course.' }, 500, headers);
  }
});
