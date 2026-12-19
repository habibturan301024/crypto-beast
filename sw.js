const CACHE="crypto-beast-v49";
const FILES=["./","./index.html","./server-status.js","./manifest.webmanifest","./icon.svg"];
self.addEventListener("install",e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("crypto-beast-")&&k!==CACHE).map(k=>caches.delete(k).catch(()=>false)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",e=>{
 if(e.request.method!=="GET"||e.request.headers.has("range"))return;
 const url=new URL(e.request.url);
 if(url.origin!==self.location.origin)return;
 if(e.request.mode==="navigate"){
  e.respondWith(fetch(e.request).then(res=>{
   if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(e.request,copy)).catch(()=>{})}
   return res;
  }).catch(()=>caches.match("./index.html").catch(()=>undefined).then(hit=>hit||Response.error())));
  return;
 }
 e.respondWith(caches.match(e.request).catch(()=>undefined).then(hit=>hit||fetch(e.request).then(res=>{
  if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(e.request,copy)).catch(()=>{})}
  return res;
 }).catch(()=>Response.error())));
});
self.addEventListener("push",event=>{
 let payload={};
 try{payload=event.data?event.data.json():{};}catch(_){
  try{const text=event.data?event.data.text():"";payload={body:typeof text==="string"?text:""};}
  catch(_){payload={};}
 }
 if(!payload||typeof payload!=="object"||Array.isArray(payload))payload={};
 const title=typeof payload.title==="string"&&payload.title.trim()?payload.title.trim().slice(0,80):"Crypto Beast";
 const body=typeof payload.body==="string"&&payload.body.trim()?payload.body.trim().slice(0,240):"Paper hesapta yeni bir güncelleme var.";
 const requestedUrl=typeof payload.url==="string"?payload.url:"./";
 let target="./";
 try{const parsed=new URL(requestedUrl,self.location.origin);if(parsed.origin===self.location.origin)target=parsed.href;}catch(_){}
 event.waitUntil(self.registration.showNotification(title,{body,icon:"./icon.svg",badge:"./icon.svg",tag:"crypto-beast-update",data:{url:target}}));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const requested=event.notification.data&&typeof event.notification.data.url==="string"?event.notification.data.url:"./";
 let target="./";
 try{const parsed=new URL(requested,self.location.origin);if(parsed.origin===self.location.origin)target=parsed.href;}catch(_){}
 event.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(windows=>{
  const existing=windows.find(client=>new URL(client.url).origin===self.location.origin);
  if(existing)return existing.navigate(target).then(()=>existing.focus()).catch(()=>clients.openWindow(target));
  return clients.openWindow(target);
 }).catch(()=>clients.openWindow(target)));
});
