/* STAR VISUALS — Phase 7 customer/admin project workspace. */
(function(){
  if(window.__starVisualsProjectWorkflow)return;
  window.__starVisualsProjectWorkflow=true;
  const db=window.db, $=id=>document.getElementById(id);
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const label=v=>String(v||'').replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());
  const statuses=['queued','in_progress','review','revision','completed','cancelled'];
  const say=(node,msg,bad=false)=>{if(node){node.textContent=msg;node.classList.toggle('error',bad);}};
  const fmtDate=v=>v?new Date(v).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):'';
  const safeName=v=>String(v||'delivery').toLowerCase().replace(/[^a-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'').slice(-100)||'delivery';
  const storage=()=>db.storage.from('service-project-files');
  async function currentUser(){const {data,error}=await db.auth.getUser();if(error)throw error;return data.user||null;}
  async function signFile(path){const {data,error}=await storage().createSignedUrl(path,300);if(error)throw error;return data.signedUrl;}
  function projectTitle(p,r){return r?.project_name||r?.service_type||'Editing project';}
  function statusOptions(current){return statuses.map(s=>'<option value="'+s+'" '+(s===current?'selected':'')+'>'+esc(label(s))+'</option>').join('');}
  function renderMessages(rows,userId,admin){
    if(!rows.length)return '<p class="spw-muted">No messages yet. Start the conversation below.</p>';
    return rows.map(m=>'<div class="spw-message '+(m.sender_id===userId?'mine':'')+'"><div><b>'+(m.sender_id===userId?'You':(admin?'Customer':'Star Visuals'))+'</b><time>'+esc(fmtDate(m.created_at))+'</time></div><p>'+esc(m.message)+'</p></div>').join('');
  }
  function renderFiles(rows){
    if(!rows.length)return '<p class="spw-muted">Final files will appear here when they are delivered.</p>';
    return rows.map(f=>'<div class="spw-file"><div><b>'+esc(f.file_name)+'</b><small>'+esc(f.file_kind)+' · '+(Number(f.size_bytes)/1048576).toFixed(1)+' MB</small></div><button class="outline-btn" type="button" data-spw-download="'+esc(f.id)+'">Download</button></div>').join('');
  }
  async function getRelated(projects){
    const requestIds=projects.map(p=>p.project_request_id),projectIds=projects.map(p=>p.id);
    const results=await Promise.all([
      db.from('project_requests').select('id,project_name,service_type,package_name,amount_inr,requirements,deadline').in('id',requestIds),
      db.from('service_messages').select('id,project_id,sender_id,message,created_at').in('project_id',projectIds).order('created_at'),
      db.from('service_project_files').select('id,project_id,file_name,storage_path,mime_type,size_bytes,file_kind,created_at').in('project_id',projectIds).order('created_at',{ascending:false}),
      db.from('service_revision_requests').select('id,project_id,message,status,admin_response,created_at').in('project_id',projectIds).order('created_at',{ascending:false})
    ]);
    for(const r of results)if(r.error)throw r.error;
    return {requests:new Map((results[0].data||[]).map(x=>[x.id,x])),messages:results[1].data||[],files:results[2].data||[],revisions:results[3].data||[]};
  }
  function customerCard(p,rel,user){
    const req=rel.requests.get(p.project_request_id)||{},msgs=rel.messages.filter(m=>m.project_id===p.id),files=rel.files.filter(f=>f.project_id===p.id),revs=rel.revisions.filter(r=>r.project_id===p.id);
    const openRevision=revs.some(r=>r.status==='open');
    const canRequest=['review','revision'].includes(p.status)&&Number(p.revision_count||0)<Number(p.revision_limit||0)&&!openRevision;
    const revisionUi=canRequest?'<form data-spw-revision><textarea name="message" rows="3" maxlength="3000" required placeholder="Describe the changes you need…"></textarea><button class="btn" type="submit">Request revision</button><p class="spw-feedback" aria-live="polite"></p></form>':openRevision?'<p class="spw-muted">Your revision request is being reviewed.</p>':Number(p.revision_count||0)>=Number(p.revision_limit||0)?'<p class="spw-muted">Included revision limit reached. Contact Star Visuals for additional changes.</p>':'<p class="spw-muted">Revision requests become available when your project is ready for review.</p>';
    return '<article class="spw-card" data-spw-project="'+esc(p.id)+'"><header><div><span class="eyebrow">PROJECT · '+esc(String(p.id).slice(0,8).toUpperCase())+'</span><h3>'+esc(projectTitle(p,req))+'</h3></div><span class="spw-status">'+esc(label(p.status))+'</span></header><div class="spw-progress"><span>Revisions used</span><b>'+Number(p.revision_count||0)+' / '+Number(p.revision_limit||0)+'</b></div><div class="spw-columns"><section><h4>Conversation</h4><div class="spw-messages">'+renderMessages(msgs,user.id,false)+'</div><form data-spw-message><textarea name="message" rows="2" maxlength="3000" required placeholder="Message the Star Visuals team…"></textarea><button class="outline-btn" type="submit">Send message</button><p class="spw-feedback" aria-live="polite"></p></form></section><section><h4>Deliverables</h4><div class="spw-files">'+renderFiles(files)+'</div><h4 class="spw-subhead">Revision request</h4>'+revisionUi+(revs.length?'<div class="spw-revision-history">'+revs.map(r=>'<p><b>'+esc(label(r.status))+'</b> · '+esc(r.message)+(r.admin_response?'<small>'+esc(r.admin_response)+'</small>':'')+'</p>').join('')+'</div>':'')+'</section></div></article>';
  }
  async function loadCustomer(){
    const host=$('serviceProjectWorkspace');if(!host||!db||host.dataset.loaded==='1')return;
    const user=await currentUser();if(!user)return;
    host.dataset.loaded='1';host.innerHTML='<p class="spw-muted">Loading your projects…</p>';
    const {data:projects,error}=await db.from('service_projects').select('*').eq('user_id',user.id).order('updated_at',{ascending:false});
    if(error){host.dataset.loaded='';host.innerHTML='<p class="spw-error">'+esc(error.message)+'</p>';return;}
    if(!projects?.length){host.innerHTML='<p class="spw-muted">Your paid editing projects will appear here once payment is confirmed.</p>';return;}
    try{const rel=await getRelated(projects);host.innerHTML=projects.map(p=>customerCard(p,rel,user)).join('');}
    catch(error){host.dataset.loaded='';host.innerHTML='<p class="spw-error">'+esc(error.message)+'</p>';}
  }
  async function loadAdmin(){
    const host=$('adminServiceProjectWorkspace');if(!host||!db||host.dataset.loaded==='1')return;
    const user=await currentUser();if(!user)return;
    const {data:isAdmin,error:adminError}=await db.rpc('project_request_admin_check');if(adminError||!isAdmin)return;
    host.dataset.loaded='1';host.innerHTML='<p class="spw-muted">Loading service projects…</p>';
    const {data:projects,error}=await db.from('service_projects').select('*').order('updated_at',{ascending:false}).limit(100);
    if(error){host.dataset.loaded='';host.innerHTML='<p class="spw-error">'+esc(error.message)+'</p>';return;}
    if(!projects?.length){host.innerHTML='<p class="spw-muted">No paid service projects yet.</p>';return;}
    try{
      const rel=await getRelated(projects);
      host.innerHTML=projects.map(p=>{
        const req=rel.requests.get(p.project_request_id)||{},msgs=rel.messages.filter(m=>m.project_id===p.id),files=rel.files.filter(f=>f.project_id===p.id),revs=rel.revisions.filter(r=>r.project_id===p.id);
        const revUi=revs.length?revs.map(r=>'<div class="spw-revision-admin"><b>'+esc(label(r.status))+'</b><p>'+esc(r.message)+'</p><form data-spw-revision-response="'+esc(r.id)+'"><input name="response" maxlength="1000" placeholder="Reply / resolution note" value="'+esc(r.admin_response||'')+'"><select name="status"><option value="open" '+(r.status==='open'?'selected':'')+'>Open</option><option value="accepted" '+(r.status==='accepted'?'selected':'')+'>Accepted</option><option value="declined" '+(r.status==='declined'?'selected':'')+'>Declined</option><option value="completed" '+(r.status==='completed'?'selected':'')+'>Completed</option></select><button class="outline-btn" type="submit">Save revision</button><small class="spw-feedback" aria-live="polite"></small></form></div>').join(''):'<p class="spw-muted">No revision requests yet.</p>';
        return '<article class="spw-card" data-spw-project="'+esc(p.id)+'"><header><div><span class="eyebrow">CUSTOMER · '+esc(String(p.user_id).slice(0,8))+'</span><h3>'+esc(projectTitle(p,req))+'</h3><small>'+esc(req.service_type||'')+' · '+esc(req.amount_inr?'₹'+Number(req.amount_inr).toLocaleString('en-IN'):'Paid order')+'</small></div><select data-spw-status data-previous="'+esc(p.status)+'" aria-label="Project status">'+statusOptions(p.status)+'</select></header><div class="spw-columns"><section><h4>Conversation</h4><div class="spw-messages">'+renderMessages(msgs,user.id,true)+'</div><form data-spw-message><textarea name="message" rows="2" maxlength="3000" required placeholder="Reply to customer…"></textarea><button class="outline-btn" type="submit">Send reply</button><p class="spw-feedback" aria-live="polite"></p></form></section><section><h4>Deliverables</h4><div class="spw-files">'+renderFiles(files)+'</div><form data-spw-upload class="spw-upload"><label>Upload delivery files<input type="file" name="files" multiple required accept="video/*,image/*,.zip,.pdf,.mov,.mp4,.mp3,.wav,.psd,.aep,.prproj"></label><button class="btn" type="submit">Upload & publish files</button><p class="spw-feedback" aria-live="polite"></p></form><h4 class="spw-subhead">Revision requests</h4>'+revUi+'</section></div></article>';
      }).join('');
    }catch(error){host.dataset.loaded='';host.innerHTML='<p class="spw-error">'+esc(error.message)+'</p>';}
  }
  async function uploadFiles(projectId,files,userId){
    const allow=/\.(mp4|mov|m4v|webm|mp3|wav|pdf|zip|png|jpe?g|webp|psd|aep|prproj)$/i;
    for(const file of files){
      if(!allow.test(file.name))throw new Error('Unsupported delivery file: '+file.name);
      if(file.size>524288000)throw new Error('Each delivery file must be 500 MB or smaller.');
      const path=projectId+'/'+crypto.randomUUID()+'-'+safeName(file.name);
      const {error:uploadError}=await storage().upload(path,file,{upsert:false,contentType:file.type||'application/octet-stream',cacheControl:'300'});
      if(uploadError)throw uploadError;
      const {error:rowError}=await db.from('service_project_files').insert({project_id:projectId,uploaded_by:userId,file_name:file.name,storage_path:path,mime_type:file.type||'application/octet-stream',size_bytes:file.size,file_kind:'delivery',customer_visible:true});
      if(rowError){await storage().remove([path]);throw rowError;}
    }
  }
  async function downloadFile(fileId){
    const {data:file,error}=await db.from('service_project_files').select('file_name,storage_path').eq('id',fileId).maybeSingle();
    if(error)throw error;if(!file)throw new Error('This file is not available to your account.');
    const url=await signFile(file.storage_path);const a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.download=file.file_name;a.click();
  }
  async function refreshHost(host,loader){if(host){host.dataset.loaded='';await loader();}}
  document.addEventListener('submit',async event=>{
    const form=event.target.closest('[data-spw-message],[data-spw-revision],[data-spw-upload],[data-spw-revision-response]');if(!form)return;
    event.preventDefault();const card=form.closest('[data-spw-project]'),projectId=card?.dataset.spwProject;if(!projectId)return;
    const feedback=form.querySelector('.spw-feedback'),submit=form.querySelector('button[type="submit"]');if(submit)submit.disabled=true;
    try{
      const user=await currentUser();if(!user)throw new Error('Please sign in again.');
      if(form.matches('[data-spw-message]')){
        const message=String(new FormData(form).get('message')||'').trim();if(!message)throw new Error('Write a message first.');
        const {error}=await db.from('service_messages').insert({project_id:projectId,sender_id:user.id,message});if(error)throw error;
        form.reset();say(feedback,'Message sent.');card.querySelector('.spw-messages')?.insertAdjacentHTML('beforeend',renderMessages([{sender_id:user.id,message,created_at:new Date().toISOString()}],user.id,!!$('adminServiceProjectWorkspace')));
      }else if(form.matches('[data-spw-revision]')){
        const message=String(new FormData(form).get('message')||'').trim();if(!message)throw new Error('Describe the revision you need.');
        const {error}=await db.from('service_revision_requests').insert({project_id:projectId,requested_by:user.id,message});if(error)throw error;
        say(feedback,'Revision request sent.');form.reset();form.remove();
      }else if(form.matches('[data-spw-upload]')){
        const files=[...(form.elements.files.files||[])];if(!files.length)throw new Error('Choose at least one file.');
        say(feedback,'Uploading private delivery files…');await uploadFiles(projectId,files,user.id);
        const {error:statusError}=await db.from('service_projects').update({status:'review',updated_at:new Date().toISOString()}).eq('id',projectId);if(statusError)throw statusError;
        say(feedback,'Files uploaded and shared securely. Project moved to review.');
        await refreshHost($('adminServiceProjectWorkspace'),loadAdmin);
      }else if(form.matches('[data-spw-revision-response]')){
        const fd=new FormData(form),newStatus=String(fd.get('status')),response=String(fd.get('response')||'').trim();
        const {data:before,error:beforeError}=await db.from('service_revision_requests').select('status').eq('id',form.dataset.spwRevisionResponse).maybeSingle();if(beforeError)throw beforeError;
        const {error}=await db.from('service_revision_requests').update({status:newStatus,admin_response:response,updated_at:new Date().toISOString()}).eq('id',form.dataset.spwRevisionResponse);if(error)throw error;
        if(newStatus==='completed'&&before?.status!=='completed'){
          const {data:project,error:projectReadError}=await db.from('service_projects').select('revision_count').eq('id',projectId).maybeSingle();if(projectReadError)throw projectReadError;
          const {error:projectError}=await db.from('service_projects').update({revision_count:Number(project?.revision_count||0)+1,status:'in_progress',updated_at:new Date().toISOString()}).eq('id',projectId);if(projectError)throw projectError;
        }
        say(feedback,'Revision updated.');
      }
    }catch(error){say(feedback,error.message||'Action could not be completed.',true);}
    finally{if(submit)submit.disabled=false;}
  });
  document.addEventListener('change',async event=>{
    const select=event.target.closest('[data-spw-status]');if(!select)return;
    const card=select.closest('[data-spw-project]'),old=select.dataset.previous;
    try{const {error}=await db.from('service_projects').update({status:select.value,updated_at:new Date().toISOString()}).eq('id',card.dataset.spwProject);if(error)throw error;select.dataset.previous=select.value;}
    catch(error){say(card.querySelector('.spw-feedback'),error.message,true);select.value=old;}
  });
  document.addEventListener('click',async event=>{
    const btn=event.target.closest('[data-spw-download]');if(btn){btn.disabled=true;try{await downloadFile(btn.dataset.spwDownload);}catch(error){alert(error.message||'Could not download this file.');}finally{btn.disabled=false;}return;}
    if(event.target.closest('#adminProjectRefresh'))await refreshHost($('adminServiceProjectWorkspace'),loadAdmin);
  });
  const admin=$('adminServiceProjectWorkspace'),customer=$('serviceProjectWorkspace');
  if(admin){const observer=new MutationObserver(()=>{if(!admin.classList.contains('hidden'))loadAdmin();});observer.observe(admin,{attributes:true,attributeFilter:['class']});}
  if(customer){const observer=new MutationObserver(()=>{if(!customer.classList.contains('hidden'))loadCustomer();});observer.observe(customer,{attributes:true,attributeFilter:['class']});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{loadCustomer();loadAdmin();},{once:true});else{loadCustomer();loadAdmin();}
})();
