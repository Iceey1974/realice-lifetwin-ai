// Only the public offline notice is stored here. Never cache account pages,
// requests to AI services, photos, messages, or voice recordings.
const PREFIX='realice-public-offline-';
const CACHE=PREFIX+'v1';
const OFFLINE_URL=new URL('offline.html',self.registration.scope).href;
const SCOPE_URL=new URL(self.registration.scope);
self.addEventListener('install',event=>{
 event.waitUntil(caches.open(CACHE).then(cache=>cache.add(new Request(OFFLINE_URL,{cache:'reload'}))).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
 event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(PREFIX)&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
 const req=event.request;
 const url=new URL(req.url);
 // Only same-origin GET navigations within this project's scope.
 if(req.method!=='GET'||req.mode!=='navigate'||url.origin!==SCOPE_URL.origin||!url.pathname.startsWith(SCOPE_URL.pathname))return;
 event.respondWith(fetch(req).catch(async()=>{const cache=await caches.open(CACHE);return (await cache.match(OFFLINE_URL))||new Response('RealIce requires an internet connection.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}})}));
});
