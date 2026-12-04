import { createClient } from 'jsr:@supabase/supabase-js@2';

const allowedOrigins=new Set(['https://starvisual.in','https://www.starvisual.in','https://starvisual-studio-git-preview-crea-0c5db8-sacheinsah-s-projects.vercel.app','http://localhost:3000','http://localhost:5500','http://127.0.0.1:3000','http://127.0.0.1:5500']);
function cors(req:Request){const origin=req.headers.get('Origin')||'';return {'Access-Control-Allow-Origin':allowedOrigins.has(origin)?origin:'https://starvisual.in','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin'};}
function json(data:unknown,status=200,headers:Record<string,string>={}){return new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json'}});}
function envKey(namedName:string,...fallbacks:string[]){const named=Deno.env.get(namedName);if(named){try{const parsed=JSON.parse(named);const value=parsed.default||Object.values(parsed)[0];if(typeof value==='string')return value;}catch{}}for(const name of fallbacks){const value=Deno.env.get(name);if(value)return value;}return '';}
function userClient(req:Request){return createClient(Deno.env.get('SUPABASE_URL')!,envKey('SUPABASE_PUBLISHABLE_KEYS','SUPABASE_ANON_KEY','SUPABASE_PUBLISHABLE_KEY'),{global:{headers:{Authorization:req.headers.get('Authorization')||''}},auth:{persistSession:false,autoRefreshToken:false}});}
function adminClient(){return createClient(Deno.env.get('SUPABASE_URL')!,envKey('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_SECRET_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});}
async function hmacHex(value:string,secret:string){const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(value));return Array.from(new Uint8Array(sig)).map(v=>v.toString(16).padStart(2,'0')).join('');}
function safeEqual(a:string,b:string){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
async function fulfillService(db:ReturnType<typeof adminClient>,orderId:string,userId:string){
  const {data:items,error:itemError}=await db.from('order_items').select('item_type,project_request_id,service_quote_id,service_package_id').eq('order_id',orderId);
  if(itemError)throw itemError;
  if(!items||items.length!==1||items[0].item_type!=='service'||!items[0].project_request_id)throw new Error('This order does not contain a supported service item.');
  const item=items[0];const now=new Date().toISOString();
  let revisionLimit=1;
  if(item.service_quote_id){const {data:quote,error:quoteReadError}=await db.from('service_quotes').select('revision_limit').eq('id',item.service_quote_id).maybeSingle();if(quoteReadError)throw quoteReadError;revisionLimit=Math.max(0,Number(quote?.revision_limit??1));}
  else if(item.service_package_id){const {data:pkg,error:packageError}=await db.from('service_packages').select('included_revisions').eq('id',item.service_package_id).maybeSingle();if(packageError)throw packageError;revisionLimit=Math.max(0,Number(pkg?.included_revisions??1));}
  const {data:request,error:requestError}=await db.from('project_requests').select('id,user_id,deadline').eq('id',item.project_request_id).maybeSingle();
  if(requestError)throw requestError;if(!request||request.user_id!==userId)throw new Error('The project request owner does not match the order.');
  if(item.service_quote_id){
    const {error:quoteError}=await db.from('service_quotes').update({status:'accepted',responded_at:now,updated_at:now})
      .eq('id',item.service_quote_id).eq('project_request_id',request.id);
    if(quoteError)throw quoteError;
  }
  const {error:updateRequestError}=await db.from('project_requests').update({status:'APPROVED',updated_at:now}).eq('id',request.id).eq('user_id',userId);
  if(updateRequestError)throw updateRequestError;
  const {error:projectError}=await db.from('service_projects').upsert({
    project_request_id:request.id,order_id:orderId,user_id:userId,status:'queued',revision_limit:revisionLimit,
    deadline:request.deadline?new Date(request.deadline+'T23:59:59').toISOString():null,updated_at:now,
  },{onConflict:'project_request_id'});
  if(projectError)throw projectError;
}
Deno.serve(async(req)=>{
  const headers=cors(req);if(req.method==='OPTIONS')return new Response('ok',{headers});if(req.method!=='POST')return json({error:'Method not allowed'},405,headers);
  try{
    const userDb=userClient(req);const {data:authData,error:authError}=await userDb.auth.getUser();const user=authData?.user;
    if(authError||!user)return json({error:'Authentication required.'},401,headers);
    const body=await req.json();const orderId=String(body?.orderId||'');const providerOrderId=String(body?.razorpayOrderId||'');const paymentId=String(body?.razorpayPaymentId||'');const signature=String(body?.razorpaySignature||'');
    if(!orderId||!providerOrderId||!paymentId||!signature)return json({verified:false,error:'Payment verification details are incomplete.'},400,headers);
    const db=adminClient();
    const {data:order,error:orderError}=await db.from('orders').select('id,user_id,status').eq('id',orderId).eq('user_id',user.id).maybeSingle();
    if(orderError)throw orderError;if(!order)return json({verified:false,error:'Order not found.'},404,headers);
    const {data:tx,error:txError}=await db.from('payment_transactions').select('id,provider_order_id,amount,currency,status').eq('order_id',order.id).eq('provider','razorpay').eq('provider_order_id',providerOrderId).maybeSingle();
    if(txError)throw txError;if(!tx)return json({verified:false,error:'Payment transaction not found.'},404,headers);
    if(order.status==='paid'&&tx.status==='captured'){await fulfillService(db,order.id,user.id);return json({verified:true,orderId:order.id,alreadyVerified:true},200,headers);}
    const secret=String(Deno.env.get('RAZORPAY_KEY_SECRET')||'').trim();if(!secret)throw new Error('RAZORPAY_KEY_SECRET is not configured.');
    const expected=await hmacHex(providerOrderId+'|'+paymentId,secret);if(!safeEqual(expected,signature))return json({verified:false,error:'Invalid payment signature.'},400,headers);
    const {data:settings,error:settingsError}=await db.from('asset_payment_settings').select('razorpay_key_id').eq('id',1).maybeSingle();if(settingsError)throw settingsError;
    const keyId=String(Deno.env.get('RAZORPAY_KEY_ID')||settings?.razorpay_key_id||'').trim();if(!keyId)throw new Error('Razorpay Key ID is not configured.');
    const response=await fetch('https://api.razorpay.com/v1/payments/'+encodeURIComponent(paymentId),{headers:{Authorization:'Basic '+btoa(keyId+':'+secret)}});
    const payment=await response.json();if(!response.ok)return json({verified:false,error:payment?.error?.description||'Could not verify payment with Razorpay.'},502,headers);
    if(payment.order_id!==providerOrderId||Number(payment.amount)!==Math.round(Number(tx.amount)*100)||payment.currency!=='INR')return json({verified:false,error:'Payment amount, currency, or provider order does not match.'},400,headers);
    if(payment.status!=='captured')return json({verified:false,pendingCapture:true,error:'Payment is not captured yet. Do not pay again; wait for confirmation.'},409,headers);
    const now=new Date().toISOString();
    const {error:updateTxError}=await db.from('payment_transactions').update({provider_payment_id:payment.id,status:'captured',payment_method:payment.method||null,captured_at:now,updated_at:now,provider_payload:{payment_id:payment.id,payment_status:payment.status,method:payment.method||null}}).eq('id',tx.id);
    if(updateTxError)throw updateTxError;
    const {error:updateOrderError}=await db.from('orders').update({status:'paid',paid_at:now,updated_at:now}).eq('id',order.id);
    if(updateOrderError)throw updateOrderError;
    await fulfillService(db,order.id,user.id);
    return json({verified:true,orderId:order.id},200,headers);
  }catch(error){console.error('verify-service-payment failed',error);return json({verified:false,error:error instanceof Error?error.message:'Payment verification failed.'},500,headers);}
});
