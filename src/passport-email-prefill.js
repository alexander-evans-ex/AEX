// Register email capture + Stripe prefilled_email (sandbox branch).
// Fix: link text is "Register for your Passport" (not "Register Passport") and the
// form renders an email label with no email input, so the earlier patch never
// intercepted the click and never captured an email.
const BACKEND='https://script.google.com/macros/s/AKfycbz6Ya-bFI_p1nxqLjXs9FdjtHBfho1BgZT2rQLItPXRCdOQV-8xoKca4GRVPmC9jnyAyw/exec';
const FALLBACK_LINK='https://buy.stripe.com/test_9B628s8dM9gA5cE4Kz4c800';
const isTestHost=/vercel\.app$/.test(location.hostname)||/localhost|127\.0\.0\.1/.test(location.hostname);
let busy=false;
function registerLink(){return [...document.querySelectorAll('a,button')].find(el=>/register[\s\S]*passport/i.test(el.textContent||'')&&!/waitlist/i.test(el.textContent||''));}
function ensureEmailField(){
 const link=registerLink();
 if(!link||document.getElementById('aeex-register-email'))return;
 const wrap=document.createElement('div');
 wrap.id='aeex-register-email-wrap';
 wrap.style.cssText='margin:0 0 14px;max-width:100%';
 const label=document.createElement('label');
 label.htmlFor='aeex-register-email';
 label.textContent='Email (same as checkout)';
 label.style.cssText='display:block;margin:0 0 6px;font:inherit';
 const input=document.createElement('input');
 input.id='aeex-register-email';input.name='email';input.type='email';
 input.required=true;input.autocomplete='email';input.placeholder='you@example.com';
 const fromUrl=new URLSearchParams(location.search).get('email');
 if(fromUrl)input.value=fromUrl;
 input.style.cssText='display:block;width:100%;max-width:420px;box-sizing:border-box;padding:12px;border:1px solid #888;border-radius:8px;font:inherit';
 wrap.append(label,input);
 link.parentNode.insertBefore(wrap,link);
}
window.addEventListener('click',async ev=>{
 const link=ev.target.closest&&ev.target.closest('a,button');
 if(!link||link!==registerLink())return;
 const q=new URLSearchParams(location.search);
 if(q.get('passport')==='resume'||q.get('passport')==='confirmation')return;
 ev.preventDefault();ev.stopPropagation();
 if(busy)return;
 ensureEmailField();
 const input=document.getElementById('aeex-register-email');
 const email=(input&&input.value.trim().toLowerCase())||'';
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){if(input){input.focus();if(input.reportValidity)input.reportValidity();}return;}
 busy=true;
 const original=link.textContent;
 link.textContent='Reserving your passport...';
 try{
  const r=await fetch(BACKEND,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({tab:'PassportRegistrations',type:'passport',testMode:isTestHost,action:'reserve',email})});
  const o=await r.json();
  if(o.soldOut){location.href='?passport=waitlist&email='+encodeURIComponent(email);return;}
  if(!o.ok||!o.orderReference)throw new Error(o.error||'reserve failed');
  const base=link.href&&link.href.includes('buy.stripe.com')?link.href:FALLBACK_LINK;
  const u=new URL(base);
  u.searchParams.set('client_reference_id',o.orderReference);
  u.searchParams.set('prefilled_email',email);
  location.href=u.toString();
 }catch(err){busy=false;link.textContent=original;alert('Reservation could not be completed. Please try again.');}
},true);
setInterval(ensureEmailField,600);
ensureEmailField();
