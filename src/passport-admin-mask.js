// Mask the Admin Dashboard ADMIN TOKEN field (sandbox branch).
// Admin UI may render inside a same-origin iframe, so search those too.
function allDocs(){
  const docs=[document];
  document.querySelectorAll('iframe').forEach(f=>{try{if(f.contentDocument)docs.push(f.contentDocument);}catch(e){}});
  return docs;
}
function findInDoc(doc){
  const labels=[...doc.querySelectorAll('label,div,span,p')];
  for(const lab of labels){
    if((lab.textContent||'').trim()!=='ADMIN TOKEN')continue;
    if(lab.htmlFor){const byId=doc.getElementById(lab.htmlFor);if(byId)return byId;}
    const inside=lab.querySelector('input');if(inside)return inside;
    let n=lab.nextElementSibling;
    while(n){if(n.tagName==='INPUT')return n;const q=n.querySelector&&n.querySelector('input');if(q)return q;n=n.nextElementSibling;}
    let p=lab.parentElement;
    for(let i=0;i<4&&p;i++){const q=p.querySelector('input');if(q)return q;p=p.parentElement;}
  }
  return doc.querySelector('input[aria-label*="ADMIN TOKEN" i],input[name*="adminToken" i],input[id*="adminToken" i]');
}
function findTokenInput(){for(const doc of allDocs()){const el=findInDoc(doc);if(el)return el;}return null;}
function maskToken(){
  const input=findTokenInput();
  if(!input)return;
  if(input.type!=='password'&&!input.dataset.aeexShow)input.type='password';
  input.setAttribute('autocomplete','off');
  input.setAttribute('autocapitalize','off');
  input.setAttribute('autocorrect','off');
  input.setAttribute('spellcheck','false');
  if(input.dataset.aeexMasked)return;
  input.dataset.aeexMasked='1';input.style.maxWidth='calc(100% - 84px)';input.style.boxSizing='border-box';
  const toggle=input.ownerDocument.createElement('button');
  toggle.type='button';
  toggle.textContent='Show';
  toggle.setAttribute('aria-label','Show or hide admin token');
  toggle.style.cssText='margin-left:8px;padding:6px 10px;border:1px solid #888;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer';
  toggle.addEventListener('click',()=>{
    const show=input.type==='password';
    input.dataset.aeexShow=show?'1':'';
    input.type=show?'text':'password';
    toggle.textContent=show?'Hide':'Show';
    input.focus();
  });
  input.insertAdjacentElement('afterend',toggle);
}
function hookDoc(doc){
  if(doc.__aeexMaskHooked)return;doc.__aeexMaskHooked=true;
  doc.addEventListener('click',ev=>{
    const btn=ev.target.closest&&ev.target.closest('button');
    if(!btn||!/Load real/i.test(btn.textContent||''))return;
    const input=findTokenInput();
    if(!input)return;
    setTimeout(()=>{let tries=0;const iv=setInterval(()=>{tries++;const s=Object.getOwnPropertyDescriptor(input.ownerDocument.defaultView.HTMLInputElement.prototype,'value');if(s&&s.set)s.set.call(input,'');else input.value='';input.dispatchEvent(new input.ownerDocument.defaultView.Event('input',{bubbles:true}));input.dataset.aeexShow='';input.type='password';if(tries>20)clearInterval(iv);},200);},800);
  },true);
}
setInterval(()=>{allDocs().forEach(hookDoc);maskToken();},400);
maskToken();


// Clear + re-mask the admin token after ANY Load outcome (success or wrong token).
(function(){
  function docs(){
    const out=[document];
    document.querySelectorAll('iframe').forEach(f=>{try{if(f.contentDocument)out.push(f.contentDocument);}catch(e){}});
    return out;
  }
  function findToken(){
    let best=null,bestScore=-1;
    for(const d of docs()){
      for(const i of d.querySelectorAll('input')){
        const meta=((i.type||'')+' '+(i.id||'')+' '+(i.name||'')+' '+(i.placeholder||'')+' '+((i.getAttribute&&i.getAttribute('aria-label'))||'')).toLowerCase();
        if(i.type!=='password'&&!meta.includes('token')&&!meta.includes('admin'))continue;
        let score=0,node=i;
        for(let depth=0;depth<7&&node;depth++){
          const t=(node.innerText||node.textContent||'').toUpperCase();
          if(t.includes('ADMIN TOKEN'))score+=5;
          if(t.includes('LOAD REAL'))score+=3;
          node=node.parentElement;
        }
        if(score>bestScore){bestScore=score;best=i;}
      }
    }
    return bestScore>0?best:null;
  }
  function clearToken(){
    const i=findToken();
    if(!i)return;
    const w=(i.ownerDocument&&i.ownerDocument.defaultView)||window;
    const proto=w.HTMLInputElement&&w.HTMLInputElement.prototype;
    const desc=proto&&Object.getOwnPropertyDescriptor(proto,'value');
    if(desc&&desc.set)desc.set.call(i,'');else i.value='';
    i.dispatchEvent(new w.Event('input',{bubbles:true}));
    i.dispatchEvent(new w.Event('change',{bubbles:true}));
    i.type='password';
    if(i.dataset)i.dataset.aeexShow='';
    const p=i.parentElement;
    if(p)p.querySelectorAll('button').forEach(b=>{
      if(/^(show|hide)$/i.test((b.textContent||'').trim()))b.textContent='Show';
    });
  }
  function ensureMasked(){
    const i=findToken();
    if(i&&i.type!=='password'&&!(i.dataset&&i.dataset.aeexShow))i.type='password';
  }
  function onLoadClick(e){
    const b=e.target&&e.target.closest&&e.target.closest('button');
    if(!b||!/load real/i.test(b.textContent||''))return;
    [900,1500,2400,3600].forEach(ms=>setTimeout(clearToken,ms));
  }
  ensureMasked();
  setInterval(ensureMasked,600);
  document.addEventListener('click',onLoadClick,true);
  setInterval(()=>{
    docs().slice(1).forEach(d=>{
      if(d.__aeexAdminClear)return;
      d.__aeexAdminClear=1;
      d.addEventListener('click',onLoadClick,true);
    });
  },800);
})();
