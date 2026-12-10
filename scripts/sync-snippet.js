(function(){try{
var K='hav2',ST=Storage.prototype,set=ST.setItem,tm,x=new XMLHttpRequest();
function push(){var d=localStorage.getItem(K);if(d==null)return;fetch('/api/state',{method:'PUT',headers:{'Content-Type':'application/json','X-Requested-With':'fetch'},body:JSON.stringify({data:d})}).catch(function(){})}
x.open('GET','/api/state',false);x.setRequestHeader('X-Requested-With','fetch');x.send();
if(x.status===200){var r=JSON.parse(x.responseText),u=localStorage.getItem('hav_uid'),same=u===String(r.uid);
 if(!same){localStorage.removeItem('hav_keys');localStorage.removeItem('hav_mcp2');localStorage.removeItem('hav_mcp');localStorage.removeItem('hav_gp');localStorage.removeItem('hav_gp0');try{sessionStorage.removeItem('hav_gp')}catch(e){}if(!r.data)localStorage.removeItem(K)}
 if(r.data)set.call(localStorage,K,r.data);
 set.call(localStorage,'hav_uid',String(r.uid));
 if(!r.data&&localStorage.getItem(K))setTimeout(push,1500)}
ST.setItem=function(k,v){set.apply(this,arguments);if(this===localStorage&&k===K){clearTimeout(tm);tm=setTimeout(push,1200)}};
}catch(e){}})();
;(function(){try{
var H={'X-Requested-With':'fetch','Content-Type':'application/json'};
function badge(t){var b=document.getElementById('havTrial');
 if(!t||t.kind!=='trial'){if(b)b.remove();return}
 if(!b){b=document.createElement('a');b.id='havTrial';b.href='/account';b.style.cssText='position:fixed;right:12px;bottom:12px;z-index:9999;padding:8px 12px;border-radius:999px;background:#0b6b4f;color:#fff;font:600 13px system-ui;text-decoration:none;box-shadow:0 2px 10px rgba(0,0,0,.25)';document.body.appendChild(b)}
 b.textContent=t.left>0?'Zbývá '+t.left+' z '+t.total+' testů zdarma':'Testy zdarma vyčerpány – aktivovat předplatné';
 if(t.left<=0)b.style.background='#b3261e'}
function refresh(){fetch('/api/me',{headers:H}).then(function(r){return r.ok?r.json():null}).then(function(m){if(m)badge(m.trial)}).catch(function(){})}
window.__scanGate=async function(){try{
 var r=await fetch('/api/trial/consume',{method:'POST',headers:H,body:'{}'});
 if(r.status===402){badge({kind:'trial',left:0,total:3});
  if(confirm('Bezplatné testy jsou vyčerpané. Pro další skeny je nutné měsíční předplatné.\n\nOtevřít stránku Účet a předplatné?'))location.href='/account';return false}
 if(r.ok){var j=await r.json().catch(function(){return{}});refresh()}
 return true}catch(e){return true}};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',refresh);else refresh();
}catch(e){}})();
;(function(){try{fetch('/api/topup',{headers:{'X-Requested-With':'fetch'}}).then(function(r){return r.ok?r.json():null}).then(function(j){if(j)window.__TOPUP=j}).catch(function(){})}catch(e){}})();
