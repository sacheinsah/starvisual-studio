import { createClient } from 'jsr:@supabase/supabase-js@2';

const allowedOrigins = new Set([
  'https://starvisual.in','https://www.starvisual.in','https://starvisual-studio-git-preview-crea-0c5db8-sacheinsah-s-projects.vercel.app',
  'http://localhost:3000','http://localhost:5500',
  'http://127.0.0.1:3000','http://127.0.0.1:5500',
]);
function cors(req: Request) {
  const origin=req.headers.get('Origin')||'';
  return {'Access-Control-Allow-Origin':allowedOrigins.has(origin)?origin:'https://starvisual.in',
    'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin'};
}
function json(data: unknown,status=200,headers:Record<string,string>={}) {
  return new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json'}});
}
function keyFromEnv(namedName:string,...fallbacks:string[]) {
  const named=Deno.env.get(namedName);
  if(named){try{const parsed=JSON.parse(named);const value=parsed.default||Object.values(parsed)[0];if(typeof value==='string')return value;}catch{}}
  for(const name of fallbacks){const value=Deno.env.get(name);if(value)return value;}
  return '';
}
function userClient(req:Request) {
  const key=keyFromEnv('SUPABASE_PUBLISHABLE_KEYS','SUPABASE_ANON_KEY','SUPABASE_PUBLISHABLE_KEY');
  if(!key)throw new Error('Supabase publishable key is not configured.');
  return createClient(Deno.env.get('SUPABASE_URL')!,key,{global:{headers:{Authorization:req.headers.get('Authorization')||''}},auth:{persistSession:false,autoRefreshToken:false}});
}
function adminClient() {
  const key=keyFromEnv('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_SECRET_KEY');
  if(!key)throw new Error('Supabase server secret is not configured.');
  return createClient(Deno.env.get('SUPABASE_URL')!,key,{auth:{persistSession:false,autoRefreshToken:false}});
}
function orderNumber(){return 'SVS-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomUUID().slice(0,8).toUpperCase();}
Deno.serve(async(req)=>{
  const headers=cors(req);
  if(req.method==='OPTIONS')return new Response('ok',{headers});
  if(req.method!=='POST')return json({error:'Method not allowed'},405,headers);
  let db:ReturnType<typeof adminClient>|null=null;
  let localOrderId='';
  try{
    const userDb=userClient(req);
    const {data:authData,error:authError}=await userDb.auth.getUser();
    const user=authData?.user;
    if(authError||!user)return json({error:'Authentication required.'},401,headers);
    const body=await req.json();
    const projectRequestId=String(body?.projectRequestId||'');
    const servicePackageId=String(body?.servicePackageId||'');
    const quoteId=String(body?.quoteId||'');
    if(!projectRequestId||Boolean(servicePackageId)===Boolean(quoteId)){
      return json({error:'Provide a project request and exactly one fixed package or quote.'},400,headers);
    }
    db=adminClient();
    const {data:request,error:requestError}=await db.from('project_requests')
      .select('id,user_id,project_name,service_type,request_type,service_package_id,status')
      .eq('id',projectRequestId).eq('user_id',user.id).maybeSingle();
    if(requestError)throw requestError;
    if(!request)return json({error:'Project request not found.'},404,headers);
    let amount=0,title='',description='',itemFields:Record<string,unknown>={};
    if(quoteId){
      const {data:quote,error:quoteError}=await db.from('service_quotes')
        .select('id,project_request_id,version,amount,currency,scope_of_work,status,expires_at')
        .eq('id',quoteId).eq('project_request_id',projectRequestId).maybeSingle();
      if(quoteError)throw quoteError;
      if(!quote||quote.status!=='sent')return json({error:'This quotation is no longer available to accept.'},409,headers);
      if(quote.expires_at&&new Date(quote.expires_at).getTime()<=Date.now())return json({error:'This quotation has expired. Please request an updated quote.'},409,headers);
      const {data:latest,error:latestError}=await db.from('service_quotes').select('id,version')
        .eq('project_request_id',projectRequestId).order('version',{ascending:false}).limit(1).maybeSingle();
      if(latestError)throw latestError;
      if(latest?.id!==quote.id)return json({error:'A newer quotation is available. Refresh your dashboard.'},409,headers);
      amount=Number(quote.amount);title=request.project_name||request.service_type||'Custom editing project';
      description=quote.scope_of_work;itemFields={service_quote_id:quote.id};
    }else{
      if(request.request_type!=='fixed'||request.service_package_id!==servicePackageId){
        return json({error:'This request is not linked to the selected fixed-price package.'},409,headers);
      }
      const {data:pkg,error:packageError}=await db.from('service_packages')
        .select('id,name,description,price_inr,pricing_mode,published,currency')
        .eq('id',servicePackageId).eq('published',true).maybeSingle();
      if(packageError)throw packageError;
      if(!pkg||pkg.pricing_mode!=='fixed'||Number(pkg.price_inr)<=0){
        return json({error:'This package is not configured for fixed-price checkout.'},409,headers);
      }
      amount=Number(pkg.price_inr);title=pkg.name;description=pkg.description||'Fixed-price editing service';
      itemFields={service_package_id:pkg.id};
    }
    if(!Number.isFinite(amount)||amount<=0||amount>10000000) return json({error:'The service price is invalid. Please contact Star Visuals.'},400,headers);

    const lookup=db.from('order_items').select('id,order_id').eq('item_type','service').eq('project_request_id',projectRequestId);
    const {data:existingItems,error:itemsLookupError}=quoteId
      ?await lookup.eq('service_quote_id',quoteId).limit(1)
      :await lookup.eq('service_package_id',servicePackageId).limit(1);
    if(itemsLookupError)throw itemsLookupError;
    let order:any=null;
    if(existingItems?.[0]){
      const {data:existingOrder,error:existingOrderError}=await db.from('orders')
        .select('id,order_number,status,total_amount').eq('id',existingItems[0].order_id).maybeSingle();
      if(existingOrderError)throw existingOrderError;
      order=existingOrder;
      if(order?.status==='paid'){
        const {data:paidItem,error:paidItemError}=await db.from('order_items')
          .select('project_request_id,service_quote_id').eq('order_id',order.id).maybeSingle();
        if(paidItemError)throw paidItemError;
        if(paidItem?.project_request_id){
          const now=new Date().toISOString();
          const {data:paidRequest,error:paidRequestError}=await db.from('project_requests')
            .select('id,user_id,deadline').eq('id',paidItem.project_request_id).maybeSingle();
          if(paidRequestError)throw paidRequestError;
          if(!paidRequest||paidRequest.user_id!==user.id)throw new Error('Paid service request owner mismatch.');
          if(paidItem.service_quote_id){
            const {error:paidQuoteError}=await db.from('service_quotes').update({status:'accepted',responded_at:now,updated_at:now})
              .eq('id',paidItem.service_quote_id).eq('project_request_id',paidRequest.id);
            if(paidQuoteError)throw paidQuoteError;
          }
          const {error:paidRequestUpdateError}=await db.from('project_requests').update({status:'APPROVED',updated_at:now})
            .eq('id',paidRequest.id).eq('user_id',user.id);
          if(paidRequestUpdateError)throw paidRequestUpdateError;
          const {error:paidProjectError}=await db.from('service_projects').upsert({
            project_request_id:paidRequest.id,order_id:order.id,user_id:user.id,status:'queued',
            deadline:paidRequest.deadline?new Date(paidRequest.deadline+'T23:59:59').toISOString():null,updated_at:now,
          },{onConflict:'project_request_id'});
          if(paidProjectError)throw paidProjectError;
        }
        return json({alreadyPaid:true,orderId:order.id,amount:Math.round(amount*100),currency:'INR'},200,headers);
      }
    }
    if(!order){
      const orderId=crypto.randomUUID();
      const number=orderNumber();
      const {data:createdOrder,error:orderError}=await db.from('orders').insert({
        id:orderId,user_id:user.id,order_number:number,currency:'INR',
        subtotal:amount,discount_amount:0,tax_amount:0,total_amount:amount,status:'pending_payment',
      }).select('id,order_number,status,total_amount').single();
      if(orderError)throw orderError;
      order=createdOrder;localOrderId=order.id;
      const {error:itemError}=await db.from('order_items').insert({
        order_id:order.id,item_type:'service',project_request_id:projectRequestId,
        title_snapshot:title,description_snapshot:description,quantity:1,unit_price:amount,line_total:amount,...itemFields,
      });
      if(itemError)throw itemError;
    }else{
      localOrderId=order.id;
      if(Number(order.total_amount)!==amount)return json({error:'The price on this request has changed. Ask Star Visuals to refresh the quote/package.'},409,headers);
      if(order.status!=='pending_payment'){
        const {error:resetError}=await db.from('orders').update({status:'pending_payment',updated_at:new Date().toISOString()}).eq('id',order.id);
        if(resetError)throw resetError;
      }
    }
    const {data:existingTx,error:txLookupError}=await db.from('payment_transactions')
      .select('provider_order_id,status,amount').eq('order_id',order.id).eq('provider','razorpay')
      .order('created_at',{ascending:false}).limit(1).maybeSingle();
    if(txLookupError)throw txLookupError;
    if(existingTx?.provider_order_id&&existingTx.status==='created'){
      const {data:settings,error:settingsError}=await db.from('asset_payment_settings').select('razorpay_key_id').eq('id',1).maybeSingle();
      if(settingsError)throw settingsError;
      const keyId=String(Deno.env.get('RAZORPAY_KEY_ID')||settings?.razorpay_key_id||'').trim();
      if(!keyId)throw new Error('Razorpay Key ID is not configured.');
      return json({orderId:order.id,orderNumber:order.order_number,providerOrderId:existingTx.provider_order_id,amount:Math.round(amount*100),currency:'INR',keyId,email:user.email||'',description:title},200,headers);
    }
    const keySecret=String(Deno.env.get('RAZORPAY_KEY_SECRET')||'').trim();
    if(!keySecret)throw new Error('RAZORPAY_KEY_SECRET is not configured.');
    const {data:settings,error:settingsError}=await db.from('asset_payment_settings').select('razorpay_key_id').eq('id',1).maybeSingle();
    if(settingsError)throw settingsError;
    const keyId=String(Deno.env.get('RAZORPAY_KEY_ID')||settings?.razorpay_key_id||'').trim();
    if(!keyId)throw new Error('Razorpay Key ID is not configured.');
    const paise=Math.round(amount*100);
    const receipt='sv_'+order.id.replaceAll('-','').slice(0,24);
    const response=await fetch('https://api.razorpay.com/v1/orders',{
      method:'POST',headers:{Authorization:'Basic '+btoa(keyId+':'+keySecret),'Content-Type':'application/json'},
      body:JSON.stringify({amount:paise,currency:'INR',receipt,partial_payment:false,
        notes:{star_visuals_order_id:order.id,item_type:'service',project_request_id:projectRequestId,service_quote_id:quoteId||'',service_package_id:servicePackageId||'',user_id:user.id}}),
    });
    const razorOrder=await response.json();
    if(!response.ok||!razorOrder?.id){
      await db.from('orders').update({status:'failed',updated_at:new Date().toISOString()}).eq('id',order.id);
      return json({error:razorOrder?.error?.description||'Could not start payment. Please try again.'},502,headers);
    }
    const {error:txError}=await db.from('payment_transactions').insert({
      order_id:order.id,provider:'razorpay',provider_order_id:razorOrder.id,
      amount,currency:'INR',status:'created',
      provider_payload:{receipt:razorOrder.receipt||receipt,provider_status:razorOrder.status||'created'},
    });
    if(txError)throw txError;
    return json({orderId:order.id,orderNumber:order.order_number,providerOrderId:razorOrder.id,amount:paise,currency:'INR',keyId,email:user.email||'',description:title},200,headers);
  }catch(error){
    if(db&&localOrderId)await db.from('orders').update({status:'failed',updated_at:new Date().toISOString()}).eq('id',localOrderId);
    console.error('create-service-payment failed',error);
    return json({error:error instanceof Error?error.message:'Unable to create service payment.'},500,headers);
  }
});
