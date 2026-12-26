// Register email capture + Stripe prefilled_email (sandbox branch).
// Fix: link text is "Register for your Passport" (not "Register Passport") and the
// form renders an email label with no email input, so the earlier patch never
// intercepted the click and never captured an email.
import { TEST_MODE, PAYMENT_LINK, PAYMENT_LINK_READY, requirePolicyAcceptance } from './passport-config.js';
const BACKEND='/api/passport';
const isTestHost=/vercel\.app$/.test(location.hostname)||/localhost|127\.0\.0\.1/.test(location.hostname);
let busy=false;
function registerLink(){return [...document.querySelectorAll('a,button')].find(el=>/register[\s\S]*passport/i.test(el.textContent||'')&&!/waitlist/i.test(el.textContent||''));}
function ensureEmailField(){
 const link=registerLink();
 if(!link||document.getElementById('aeex-register-email'))return; const existing=[...document.querySelectorAll('input[type=email]')].find(i=>i.offsetParent!==null); if(existing){existing.id=existing.id||'aeex-register-email'; return;}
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
 const policy=requirePolicyAcceptance(document);if(!policy)return;
 if(!PAYMENT_LINK_READY){alert('Registration is not open yet.');return;}
 busy=true;
 const original=link.textContent;
 link.textContent='Reserving your passport...';
 try{
  const r=await fetch(BACKEND,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({tab:'PassportRegistrations',type:'passport',testMode:TEST_MODE,action:'reserve',email,...policy})});
  const o=await r.json();
  if(o.soldOut){location.href='?passport=waitlist&email='+encodeURIComponent(email);return;}
  if(!o.ok||!o.orderReference)throw new Error(o.error||'reserve failed');
  const base=PAYMENT_LINK;
  const u=new URL(base);
  u.searchParams.set('client_reference_id',o.orderReference);
  u.searchParams.set('prefilled_email',email);
  location.href=u.toString();
 }catch(err){busy=false;link.textContent=original;alert('Reservation could not be completed. Please try again.');}
},true);
setInterval(ensureEmailField,600);
ensureEmailField();


// Waitlist email prefill: reuse only the reserve-flow email.
(function(){
  const KEY='aeex-passport-email';
  const valid=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v||'').trim());
  function savedEmail(){
    try{
      const fromUrl=(new URLSearchParams(location.search).get('email')||'').trim();
      if(valid(fromUrl)){sessionStorage.setItem(KEY,fromUrl);return fromUrl;}
      const s=(sessionStorage.getItem(KEY)||'').trim();
      return valid(s)?s:'';
    }catch(e){return '';}
  }
  function docs(){
    const out=[document];
    document.querySelectorAll('iframe').forEach(f=>{try{if(f.contentDocument)out.push(f.contentDocument);}catch(e){}});
    return out;
  }
  function isWaitlist(){
    if(new URLSearchParams(location.search).get('passport')==='waitlist')return true;
    const t=(document.body&&document.body.innerText)||'';
    return /SOLD OUT/.test(t)&&/WAITLIST/.test(t);
  }
  function findWaitlistEmail(){
    let best=null,bestScore=-1;
    for(const d of docs()){
      for(const i of d.querySelectorAll('input')){
        if(i.id==='aeex-register-email')continue;
        const meta=((i.type||'')+' '+(i.id||'')+' '+(i.name||'')+' '+(i.placeholder||'')+' '+((i.getAttribute&&i.getAttribute('aria-label'))||'')).toLowerCase();
        if(i.type!=='email'&&!meta.includes('email'))continue;
        let score=0,node=i;
        for(let depth=0;depth<7&&node;depth++){
          const t=(node.innerText||node.textContent||'').toUpperCase();
          if(t.includes('WAITLIST'))score+=3;
          if(t.includes('FULL NAME'))score+=2;
          if(t.includes('SOLD OUT'))score+=2;
          node=node.parentElement;
        }
        if(score>bestScore){bestScore=score;best=i;}
      }
    }
    return bestScore>0?best:null;
  }
  function setVal(i,v){
    const w=(i.ownerDocument&&i.ownerDocument.defaultView)||window;
    const proto=w.HTMLInputElement&&w.HTMLInputElement.prototype;
    const desc=proto&&Object.getOwnPropertyDescriptor(proto,'value');
    if(desc&&desc.set)desc.set.call(i,v);else i.value=v;
    i.dispatchEvent(new w.Event('input',{bubbles:true}));
    i.dispatchEvent(new w.Event('change',{bubbles:true}));
  }
  document.addEventListener('input',e=>{
    const t=e.target;
    if(t&&t.id==='aeex-register-email'&&valid(t.value)){
      try{sessionStorage.setItem(KEY,t.value.trim());}catch(err){}
    }
  },true);
  let tries=0;
  const iv=setInterval(()=>{
    if(++tries>80){clearInterval(iv);return;}
    if(!isWaitlist())return;
    const email=savedEmail();
    if(!email){clearInterval(iv);return;}
    const i=findWaitlistEmail();
    if(!i)return;
    if(i.dataset.aeexWaitlistPrefill){clearInterval(iv);return;}
    i.dataset.aeexWaitlistPrefill='1';
    if(!i.value)setVal(i,email);
    clearInterval(iv);
  },400);
})();
