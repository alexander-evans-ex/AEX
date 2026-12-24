// Admin enhancements (sandbox): private photo thumbnails via
// token-authorized backend action + mobile-responsive dashboard.
// Token is only sent in POST body, never in URL, never logged.
const BACKEND='https://script.google.com/macros/s/AKfycbz6Ya-bFI_p1nxqLjXs9FdjtHBfho1BgZT2rQLItPXRCdOQV-8xoKca4GRVPmC9jnyAyw/exec';
let capturedToken='';
const style=document.createElement('style');
style.textContent=`
img[alt="Private passport photo"]{width:72px;height:84px;object-fit:cover;border-radius:6px;background:#222}
@media (max-width:640px){
  html,body{overflow-x:hidden!important;max-width:100vw}
  table{display:block!important;width:100%!important;max-width:100vw!important;overflow-x:auto!important;-webkit-overflow-scrolling:touch;box-sizing:border-box}
  thead{display:none!important}
  tbody,tr{display:block!important;width:100%!important;box-sizing:border-box}
  tr{border:1px solid rgba(212,175,55,.45);border-radius:12px;padding:12px;margin:0 0 14px}
  td{display:block!important;width:100%!important;box-sizing:border-box;white-space:normal!important;word-break:break-word;padding:6px 0!important;border:none!important}
  h1{font-size:30px!important;line-height:1.15!important;word-break:break-word}
  button{max-width:100%;white-space:normal}
}`;
document.head.appendChild(style);
function tokenFromStorage(){
  try{for(let i=0;i<sessionStorage.length;i++){const k=sessionStorage.key(i);if(/admin|token/i.test(k)){const v=sessionStorage.getItem(k);if(v)return v;}}}catch(e){}
  return '';
}
function getToken(){return capturedToken||tokenFromStorage();}
document.addEventListener('click',ev=>{
  const btn=ev.target.closest&&ev.target.closest('button');
  if(!btn||!/Load real/i.test(btn.textContent||''))return;
  const input=document.querySelector('input[type="password"]');
  if(input&&input.value)capturedToken=input.value;
},true);
async function loadPhoto(img){
  if(img.dataset.aeexPhoto)return;
  const row=img.closest('tr');
  const m=row&&(row.textContent||'').match(/AEX-(?:TEST-)?[A-Z0-9]{6,}/);
  const token=getToken();
  if(!m||!token)return;
  img.dataset.aeexPhoto='loading';
  try{
    const r=await fetch(BACKEND,{method:'POST',headers:{'Content-Type':'text/plain'},cache:'no-store',body:JSON.stringify({action:'passportAdminPhoto',testMode:true,adminToken:token,orderReference:m[0]})});
    const o=await r.json();
    if(o&&o.ok&&o.data){img.src='data:'+(o.mime||'image/jpeg')+';base64,'+o.data;img.dataset.aeexPhoto='done';}
    else{img.alt='Private passport photo unavailable';img.dataset.aeexPhoto='error';}
  }catch(e){img.alt='Private passport photo unavailable';img.dataset.aeexPhoto='error';}
}
function enhance(){
  document.querySelectorAll('img[alt^="Private passport photo"]').forEach(img=>{
    if(img.complete&&img.naturalWidth>0&&!img.src.startsWith('data:'))return;
    loadPhoto(img);
  });
  document.querySelectorAll('h1').forEach(h=>{
    if(!/ADMIN DASHBOARD|PASSPORT DASHBOARD/.test(h.textContent||''))return;
    let el=h.parentElement;
    for(let i=0;i<5&&el&&el!==document.body;i++){
      el.style.maxWidth='100vw';el.style.boxSizing='border-box';el.style.overflowX='hidden';
      el=el.parentElement;
    }
  });
}
setInterval(enhance,700);
enhance();
