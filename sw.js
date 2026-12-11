// 小舟記帳離線版：把畫面檔案存在手機，沒網路也能打開
const CACHE='xz-app-v1';
const FILES=['./','./index.html','./sync.js','./manifest.webmanifest','./icon-180.png','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('xz-app-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(url.origin!==self.location.origin)return; // 寫入試算表的連線不經過快取
  if(req.mode==='navigate'){
    // 先用手機裡的畫面，馬上打開；有網路時在背景更新
    e.respondWith(caches.match('./index.html').then(hit=>{
      const net=fetch(req).then(r=>{if(r&&r.ok){const cp=r.clone();caches.open(CACHE).then(c=>c.put('./index.html',cp));}return r;}).catch(()=>null);
      return hit||net.then(r=>r||new Response('離線，且手機裡還沒有存到畫面',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}}));
    }));
    return;
  }
  e.respondWith(caches.match(req).then(hit=>{
    const net=fetch(req).then(r=>{if(r&&r.ok){const cp=r.clone();caches.open(CACHE).then(c=>c.put(req,cp));}return r;}).catch(()=>null);
    return hit||net.then(r=>r||Response.error());
  }));
});
