const CACHE="comunicazioni-vvf-v53";const ASSETS=["./","./index.html","./manifest.webmanifest","./assets/app.css","./assets/app.js","./assets/config.js","./assets/icon.svg"];self.addEventListener("install",e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));self.addEventListener("fetch",e=>{if(e.request.method!=="GET"||new URL(e.request.url).origin!==location.origin)return;e.respondWith(caches.match(e.request).then(cached=>cached||fetch(e.request).then(r=>{const copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy));return r;})));});

self.addEventListener("push",event=>{
  let payload={};
  try{payload=event.data?event.data.json():{};}catch{payload={body:event.data?.text?.()||"Hai ricevuto una nuova comunicazione."};}
  const title=payload.title||"Comunicazioni VVF";
  const options={
    body:payload.body||"Hai ricevuto una nuova comunicazione.",
    icon:"./assets/icon.svg",
    badge:"./assets/icon.svg",
    data:{url:payload.url||"./"},
    tag:payload.conversation_id||"comunicazione-vvf",
    renotify:false
  };
  event.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const target=new URL(event.notification.data?.url||"./",self.location.origin).href;
  event.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(list=>{
    for(const client of list){
      if(new URL(client.url).origin===self.location.origin){
        return client.navigate(target).then(()=>client.focus());
      }
    }
    return clients.openWindow(target);
  }));
});
