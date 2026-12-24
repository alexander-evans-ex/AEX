// Mask the Admin Dashboard ADMIN TOKEN field (sandbox branch).
function findTokenInput(){
  const inputs=[...document.querySelectorAll('input')];
  return inputs.find(el=>{
    const lab=(el.getAttribute('aria-label')||'')+' '+(el.placeholder||'')+' '+(el.name||'')+' '+(el.id||'');
    if(/admin[\s_-]*token/i.test(lab))return true;
    const wrap=el.closest('label,div,section,form');
    return wrap&&/ADMIN TOKEN/.test(wrap.textContent||'')&&el.type!=='checkbox'&&el.type!=='radio'&&el.type!=='file';
  });
}
function maskToken(){
  const input=findTokenInput();
  if(!input||input.dataset.aeexMasked)return;
  input.dataset.aeexMasked='1';
  input.type='password';
  input.setAttribute('autocomplete','off');
  input.setAttribute('autocapitalize','off');
  input.setAttribute('autocorrect','off');
  input.setAttribute('spellcheck','false');
  const toggle=document.createElement('button');
  toggle.type='button';
  toggle.textContent='Show';
  toggle.setAttribute('aria-label','Show or hide admin token');
  toggle.style.cssText='margin-left:8px;padding:6px 10px;border:1px solid #888;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer';
  toggle.addEventListener('click',()=>{
    const show=input.type==='password';
    input.type=show?'text':'password';
    toggle.textContent=show?'Hide':'Show';
    input.focus();
  });
  input.insertAdjacentElement('afterend',toggle);
}
window.addEventListener('click',ev=>{
  const btn=ev.target.closest&&ev.target.closest('button');
  if(!btn||!/Load real/i.test(btn.textContent||''))return;
  const input=findTokenInput();
  if(!input)return;
  setTimeout(()=>{input.value='';input.type='password';},800);
},true);
setInterval(maskToken,500);
maskToken();
