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
