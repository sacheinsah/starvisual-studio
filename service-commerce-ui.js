/* STAR VISUALS — fixed-price service checkout and custom quote workflow.
   Loaded only on Services, Project, Dashboard and Admin pages. */
(function(){
  if(window.__starVisualsServiceCommerceUI)return;
  window.__starVisualsServiceCommerceUI=true;
  const db=window.db;
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const money=value=>'₹'+Number(value||0).toLocaleString('en-IN',{maximumFractionDigits:2});
  function statusText(node,message,isError=false){if(!node)return;node.textContent=message;node.classList.toggle('error',isError);}
  async function loadRazorpay(){
    if(window.Razorpay)return;
    if(window.__starVisualsRazorpayLoader)return window.__starVisualsRazorpayLoader;
    window.__starVisualsRazorpayLoader=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src='https://checkout.razorpay.com/v1/checkout.js';script.async=true;
      script.onload=()=>window.Razorpay?resolve():reject(new Error('Razorpay checkout could not be initialized.'));
      script.onerror=()=>reject(new Error('Could not load secure payment checkout.'));document.head.appendChild(script);
    });
    return window.__starVisualsRazorpayLoader;
  }
  async function invoke(name,body){
    const {data,error}=await db.functions.invoke(name,{body});
    if(error){
      let payload=data;
      try{if(error.context&&typeof error.context.json==='function')payload=await error.context.json();}catch(_){}
      const err=new Error(payload?.error||data?.error||error.message||'The request could not be completed.');
      err.pendingCapture=payload?.pendingCapture===true;throw err;
    }
    if(data?.error)throw new Error(data.error);
    return data||{};
  }
  async function startCheckout(args,feedback){
    if(!db)throw new Error('Supabase is not connected.');
    const order=await invoke('create-service-payment',args);
    if(order.alreadyPaid){statusText(feedback,'This service has already been paid. Your project is in the studio queue.');return {verified:true,alreadyPaid:true};}
    if(!order.providerOrderId||!order.keyId||!order.amount)throw new Error('The payment order was incomplete. Please try again.');
    await loadRazorpay();
    statusText(feedback,'Complete your secure payment in the Razorpay window.');
    return await new Promise((resolve,reject)=>{
      let finished=false;
      const done=value=>{if(finished)return;finished=true;resolve(value);};
      const checkout=new window.Razorpay({
        key:order.keyId,amount:order.amount,currency:order.currency||'INR',
        name:'STAR VISUALS',description:order.description||'Editing service',
        order_id:order.providerOrderId,prefill:{email:order.email||''},theme:{color:'#8b5cf6'},
        modal:{ondismiss:()=>{statusText(feedback,'Checkout closed. Your request is saved; you can pay later from your Dashboard.');done({dismissed:true});}},
        handler:async response=>{
          statusText(feedback,'Payment received. Verifying with Razorpay…');
          try{
            const verified=await invoke('verify-service-payment',{
              orderId:order.orderId,razorpayOrderId:response.razorpay_order_id,
              razorpayPaymentId:response.razorpay_payment_id,razorpaySignature:response.razorpay_signature
            });
            if(!verified.verified)throw new Error(verified.error||'Payment could not be verified.');
            statusText(feedback,'Payment verified. Your editing project is now in the Star Visuals queue.');
            done({verified:true,orderId:order.orderId});
          }catch(error){
            console.error('Service payment verification failed:',error);
            statusText(feedback,error.pendingCapture
              ?'Payment capture is still pending. Do not pay again; refresh Dashboard shortly.'
              :'Payment confirmation is pending. Do not pay again; refresh Dashboard shortly or contact Star Visuals.',true);
            done({pending:true,error});
          }
        }
      });
      checkout.on('payment.failed',response=>{
        statusText(feedback,response?.error?.description||'Payment was not completed. You can retry from Dashboard.',true);
        done({failed:true});
      });
      checkout.open();
    });
  }
  window.starVisualsStartServiceCheckout=startCheckout;

  // Customer quote acceptance and fixed-package payment recovery in My Studio.
  async function loadCustomerCommerce(){
    const host=document.getElementById('serviceCommercePanel');
    if(!host||!db||host.dataset.loaded==='1')return;
    const {data:sessionData}=await db.auth.getSession();
    const user=sessionData?.session?.user;if(!user)return;
    host.dataset.loaded='1';
    const {data:requests,error}=await db.from('project_requests')
      .select('id,project_name,service_type,request_type,service_package_id,status')
      .eq('user_id',user.id).order('created_at',{ascending:false}).limit(50);
    if(error){host.dataset.loaded='';return;}
    if(!requests?.length){host.innerHTML='<div class="service-commerce-empty">No quotations or pending service payments yet.</div>';return;}
    const ids=requests.map(row=>row.id);
    const [quoteResult,projectResult]=await Promise.all([
      db.from('service_quotes').select('id,project_request_id,version,amount,scope_of_work,revision_limit,estimated_delivery_days,status,expires_at')
        .in('project_request_id',ids).eq('status','sent').order('version',{ascending:false}),
      db.from('service_projects').select('project_request_id,status').in('project_request_id',ids)
    ]);
    if(quoteResult.error||projectResult.error){host.dataset.loaded='';return;}
    const latestQuotes=new Map();
    (quoteResult.data||[]).forEach(q=>{if(!latestQuotes.has(q.project_request_id))latestQuotes.set(q.project_request_id,q);});
    const activeProjects=new Map((projectResult.data||[]).map(p=>[p.project_request_id,p]));
    const cards=[];
    for(const request of requests){
      const project=activeProjects.get(request.id);
      if(project){
        cards.push('<div class="service-commerce-item"><div><strong>'+esc(request.project_name||request.service_type)+'</strong><span>PROJECT · '+esc(project.status.replaceAll('_',' '))+'</span></div><small>Your service payment is confirmed.</small></div>');
        continue;
      }
      const quote=latestQuotes.get(request.id);
      if(quote){
        const expired=quote.expires_at&&new Date(quote.expires_at).getTime()<=Date.now();
        cards.push('<div class="service-commerce-item"><div><strong>'+esc(request.project_name||request.service_type)+'</strong><span>CUSTOM QUOTE · VERSION '+quote.version+'</span></div><p>'+esc(quote.scope_of_work)+'</p><div class="service-commerce-meta"><b>'+money(quote.amount)+'</b><small>'+Number(quote.revision_limit||0)+' revisions · '+(quote.estimated_delivery_days?quote.estimated_delivery_days+' days':'Delivery to confirm')+'</small></div><p class="auth-note" data-service-feedback aria-live="polite"></p>'+(expired?'<small>This quote has expired. Contact Star Visuals for an updated quote.</small>':'<button class="btn small-btn" type="button" data-service-quote-pay="'+esc(quote.id)+'" data-service-request="'+esc(request.id)+'">Accept quote & pay '+money(quote.amount)+' ↗</button>')+'</div>');
      }else if(request.request_type==='fixed'&&request.service_package_id){
        cards.push('<div class="service-commerce-item"><div><strong>'+esc(request.project_name||request.service_type)+'</strong><span>FIXED PACKAGE · PAYMENT PENDING</span></div><small>Your brief is saved. Complete payment to start the project.</small><p class="auth-note" data-service-feedback aria-live="polite"></p><button class="btn small-btn" type="button" data-service-fixed-pay="'+esc(request.service_package_id)+'" data-service-request="'+esc(request.id)+'">Continue to payment ↗</button></div>');
      }
    }
    host.innerHTML=cards.length?cards.join(''):'<div class="service-commerce-empty">No pending quotations or service payments.</div>';
  }
  const dashboard=document.getElementById('accountDashboard');
  if(dashboard){
    const observer=new MutationObserver(()=>{if(!dashboard.classList.contains('hidden'))loadCustomerCommerce();});
    observer.observe(dashboard,{attributes:true,attributeFilter:['class']});
    if(!dashboard.classList.contains('hidden'))loadCustomerCommerce();
    document.getElementById('serviceCommercePanel')?.addEventListener('click',async event=>{
      const button=event.target.closest('[data-service-quote-pay],[data-service-fixed-pay]');if(!button)return;
      button.disabled=true;
      const feedback=button.closest('.service-commerce-item')?.querySelector('[data-service-feedback]')||button.parentElement.querySelector('[data-service-feedback]');
      const args={projectRequestId:button.dataset.serviceRequest};
      if(button.dataset.serviceQuotePay)args.quoteId=button.dataset.serviceQuotePay;
      if(button.dataset.serviceFixedPay)args.servicePackageId=button.dataset.serviceFixedPay;
      try{const result=await startCheckout(args,feedback);if(result.verified){const panel=document.getElementById('serviceCommercePanel');if(panel)panel.dataset.loaded='';await loadCustomerCommerce();}else button.disabled=false;}
      catch(error){statusText(feedback,error.message,true);button.disabled=false;}
    });
  }

  // Admin quote composer. Existing request status and admin-note handlers remain untouched.
  const adminList=document.getElementById('adminRequests');
  async function decorateAdminRequests(){
    if(!adminList||!db)return;
    const cards=[...adminList.querySelectorAll('[data-project-request-id]')];
    const ids=cards.map(card=>card.dataset.projectRequestId).filter(Boolean);
    if(!ids.length)return;
    const sessionResult=await db.auth.getSession();const user=sessionResult.data?.session?.user;if(!user)return;
    const {data:isAdmin,error:adminError}=await db.rpc('project_request_admin_check');
    if(adminError||!isAdmin)return;
    const {data:quotes,error}=await db.from('service_quotes').select('id,project_request_id,version,amount,scope_of_work,revision_limit,estimated_delivery_days,status,expires_at')
      .in('project_request_id',ids).order('version',{ascending:false});
    if(error)return;
    const byRequest=new Map();
    (quotes||[]).forEach(q=>{if(!byRequest.has(q.project_request_id))byRequest.set(q.project_request_id,q);});
    cards.forEach(card=>{
      if(card.querySelector('.sv-quote-panel'))return;
      const requestId=card.dataset.projectRequestId;const quote=byRequest.get(requestId);
      const panel=document.createElement('section');panel.className='sv-quote-panel';
      panel.innerHTML='<div class="sv-quote-current">'+(quote?'<span>LATEST QUOTE · V'+quote.version+' · '+esc(quote.status.toUpperCase())+'</span><strong>'+money(quote.amount)+'</strong><p>'+esc(quote.scope_of_work)+'</p>':'<span>NO QUOTE SENT YET</span>')+'</div>'+
        '<form class="sv-quote-form" data-quote-request="'+esc(requestId)+'"><div class="form-grid"><label>Quote amount (₹)<input name="amount" type="number" min="1" step="0.01" required></label><label>Revision rounds<input name="revisions" type="number" min="0" step="1" value="1" required></label><label>Delivery days<input name="days" type="number" min="1" step="1" value="7"></label><label>Expires in days<input name="expiry" type="number" min="1" step="1" value="7"></label></div><label>Scope of work<textarea name="scope" rows="3" required placeholder="List deliverables, included editing work and any exclusions."></textarea></label><button class="outline-btn" type="submit">'+(quote?'Send revised quote':'Create & send quote')+'</button><p class="auth-note" data-quote-feedback aria-live="polite"></p></form>';
      card.appendChild(panel);
    });
  }
  if(adminList){
    const observer=new MutationObserver(()=>decorateAdminRequests());
    observer.observe(adminList,{childList:true});
    if(adminList.querySelector('[data-project-request-id]'))decorateAdminRequests();
    adminList.addEventListener('submit',async event=>{
      const form=event.target.closest('.sv-quote-form');if(!form)return;event.preventDefault();
      const feedback=form.querySelector('[data-quote-feedback]');const submit=form.querySelector('button[type="submit"]');
      submit.disabled=true;statusText(feedback,'Saving quotation…');
      try{
        const {data:sessionData}=await db.auth.getSession();const user=sessionData?.session?.user;
        if(!user)throw new Error('Admin session expired. Please sign in again.');
        const requestId=form.dataset.quoteRequest;
        const {data:existingItems,error:existingItemsError}=await db.from('order_items').select('order_id')
          .eq('project_request_id',requestId).eq('item_type','service');
        if(existingItemsError)throw existingItemsError;
        const existingOrderIds=(existingItems||[]).map(item=>item.order_id);
        if(existingOrderIds.length){
          const {data:pendingOrders,error:pendingError}=await db.from('orders').select('id')
            .in('id',existingOrderIds).eq('status','pending_payment');
          if(pendingError)throw pendingError;
          if(pendingOrders?.length)throw new Error('A service checkout is already pending for this request. Ask the customer to finish or close that payment before sending a revised quote.');
        }
        const amount=Number(form.elements.amount.value);const scope=String(form.elements.scope.value||'').trim();
        const revisions=Number(form.elements.revisions.value);const days=Number(form.elements.days.value)||null;const expiryDays=Number(form.elements.expiry.value)||7;
        if(!Number.isFinite(amount)||amount<=0||!scope)throw new Error('Enter a valid quote amount and scope.');
        const {data:latest,error:latestError}=await db.from('service_quotes').select('version').eq('project_request_id',requestId).order('version',{ascending:false}).limit(1).maybeSingle();
        if(latestError)throw latestError;
        const now=new Date();const expiresAt=new Date(now.getTime()+expiryDays*86400000).toISOString();
        const {data:quote,error:insertError}=await db.from('service_quotes').insert({
          project_request_id:requestId,version:Number(latest?.version||0)+1,amount,currency:'INR',
          scope_of_work:scope,revision_limit:revisions,estimated_delivery_days:days,
          status:'sent',expires_at:expiresAt,sent_at:now.toISOString(),created_by:user.id
        }).select('id,version,amount,scope_of_work,status').single();
        if(insertError)throw insertError;
        const {error:supersedeError}=await db.from('service_quotes').update({status:'superseded',updated_at:now.toISOString()})
          .eq('project_request_id',requestId).neq('id',quote.id).eq('status','sent');
        if(supersedeError)console.warn('Previous quote could not be marked superseded:',supersedeError);
        const {error:updateError}=await db.from('project_requests').update({status:'QUOTED',amount_inr:Math.round(amount),updated_at:now.toISOString()}).eq('id',requestId);
        if(updateError)throw updateError;
        const current=form.parentElement.querySelector('.sv-quote-current');
        if(current)current.innerHTML='<span>LATEST QUOTE · V'+quote.version+' · SENT</span><strong>'+money(quote.amount)+'</strong><p>'+esc(quote.scope_of_work)+'</p>';
        form.reset();form.elements.revisions.value='1';form.elements.days.value='7';form.elements.expiry.value='7';
        statusText(feedback,'Quote sent. The customer can review and pay from Dashboard.');
        const btn=form.querySelector('button[type="submit"]');if(btn)btn.textContent='Send revised quote';
      }catch(error){console.error('Service quote save failed:',error);statusText(feedback,error.message||'Could not save the quote.',true);}
      finally{submit.disabled=false;}
    });
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',decorateAdminRequests,{once:true});
  else decorateAdminRequests();
})();