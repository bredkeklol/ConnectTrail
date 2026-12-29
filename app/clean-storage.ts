import { SUPABASE_SESSION_KEY } from './supabase-auth';
import { flushPendingRouteWrites, queueRouteWrite, readPendingRouteWrites } from './route-sync';
import { flushPendingEventCompletions, queueEventCompletion, readPendingEventCompletions } from './event-completion-sync';
const shared=new Set([SUPABASE_SESSION_KEY,'patikayolcusu-language']);
const prefix=()=>{let user='new';try{user=JSON.parse(window.localStorage.getItem(SUPABASE_SESSION_KEY)||'{}').user?.id||'new'}catch{}return `connecttrail-clean-v433:${user}:`};
const ACTIVE_CLUB_KEY='connecttrail-active-club-id';
const clubScopedKeys=new Set(['patikayolcusu-guides','patikayolcusu-announcements','patikayolcusu-events','patikayolcusu-club-profile','patikayolcusu-club-invitations','patikayolcusu-club-reviews','patikayolcusu-club-admin-notifications','patikayolcusu-club-profile-draft']);
const storageKey=(key:string)=>{const base=prefix();if(shared.has(key))return key;if(!clubScopedKeys.has(key))return base+key;const clubId=typeof window==='undefined'?'':window.localStorage.getItem(base+ACTIVE_CLUB_KEY)||'';if(!clubId)return base+key;const scoped=`${base}${key}:club:${clubId}`;if(clubId==='primary-club-clean-v433'&&!window.localStorage.getItem(scoped)){const legacy=window.localStorage.getItem(base+key);if(legacy!==null)window.localStorage.setItem(scoped,legacy)}return scoped};
export const appStorage={
 getItem(key:string){return typeof window==='undefined'?null:window.localStorage.getItem(storageKey(key))},
 setItem(key:string,value:string){window.localStorage.setItem(storageKey(key),value)},
 removeItem(key:string){window.localStorage.removeItem(storageKey(key))},
 get length(){return typeof window==='undefined'?0:Object.keys(window.localStorage).filter(k=>k.startsWith(prefix())).length},
 key(index:number){return Object.keys(window.localStorage).filter(k=>k.startsWith(prefix()))[index]?.slice(prefix().length)||null}
};
/** Removes every locally cached record for the signed-out user plus offline caches. */
export function clearUserLocalData(userId?: string) {
  try {
    let id = userId || "";
    if (!id) { try { id = String(JSON.parse(window.localStorage.getItem(SUPABASE_SESSION_KEY) || "{}").user?.id || ""); } catch { id = ""; } }
    if (id) {
      const userPrefix = `connecttrail-clean-v433:${id}:`;
      const keys: string[] = [];
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (key && key.startsWith(userPrefix)) keys.push(key);
      }
      for (const key of keys) window.localStorage.removeItem(key);
    }
    window.localStorage.removeItem(ACTIVE_CLUB_KEY);
  } catch { /* depolama erişimi yoksa oturum yine kapatılır */ }
  try {
    if (typeof caches !== "undefined") {
      void caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("connecttrail-")).map(key => caches.delete(key)))).catch(() => undefined);
    }
  } catch { /* caches API yoksa yoksay */ }
}
export function activeClubId(){return appStorage.getItem(ACTIVE_CLUB_KEY)||''}
export function setActiveClubId(id:string){if(id)appStorage.setItem(ACTIVE_CLUB_KEY,id);else appStorage.removeItem(ACTIVE_CLUB_KEY)}
export function currentProfileName(){try{return JSON.parse(appStorage.getItem('patikayolcusu-participant-profile')||'{}').name||''}catch{return ''}}
const readRoutePlannerMapLayer=()=>{try{const value=appStorage.getItem('connecttrail-route-planner-layer');return value==='map'||value==='satellite'||value==='terrain'?value:'satellite'}catch{return 'satellite'}};
const rememberRouteMapLayer=(data:unknown,fallback:string)=>{try{if(!data||typeof data!=='object')return;const record=data as Record<string,unknown>;const metadata=record.metadata&&typeof record.metadata==='object'&&!Array.isArray(record.metadata)?record.metadata as Record<string,unknown>:{};const raw=metadata.mapLayer??record.mapLayer??fallback;const layer=raw==='map'||raw==='standard'||raw==='satellite'||raw==='terrain'?raw:'satellite';const layers=JSON.parse(appStorage.getItem('connecttrail-route-map-layers')||'{}') as Record<string,string>;if(typeof record.routeKey==='string'&&record.routeKey)layers[record.routeKey]=layer;if(typeof record.id==='number'||typeof record.id==='string')layers[String(record.id)]=layer;appStorage.setItem('connecttrail-route-map-layers',JSON.stringify(layers))}catch{}};
type OfflineWalkingRoutePayload={points?:unknown;activity?:unknown};
type OfflineRoutePayload={routeKey?:unknown;metadata?:unknown;name?:unknown;status?:unknown;routeMode?:unknown;completedAt?:unknown;createdAt?:unknown;points?:unknown;elevationProfile?:unknown;[key:string]:unknown};
const offlineWalkingRouteResponse=(bodyText:string):Response|null=>{
  try{
    const payload=JSON.parse(bodyText) as OfflineWalkingRoutePayload|null;
    if(!payload||typeof payload!=='object'||!Array.isArray(payload.points))return null;
    const rawPoints:unknown[]=payload.points;
    const points:Array<{lat:number;lon:number;ele?:number}>=[];for(const raw of rawPoints){
      if(!raw||typeof raw!=='object'||!('lat' in raw)||!('lon' in raw))continue;
      if(typeof raw.lat!=='number'||!Number.isFinite(raw.lat)||typeof raw.lon!=='number'||!Number.isFinite(raw.lon))continue;
      const ele='ele' in raw&&typeof raw.ele==='number'&&Number.isFinite(raw.ele)?raw.ele:undefined;
      points.push(ele===undefined?{lat:raw.lat,lon:raw.lon}:{lat:raw.lat,lon:raw.lon,ele});
    }
    if(points.length<2)return null;
    let distanceKm=0;
    for(let index=1;index<points.length;index++){
      const previous=points[index-1],point=points[index];
      const rad=Math.PI/180;
      const dLat=(point.lat-previous.lat)*rad;
      const dLon=(point.lon-previous.lon)*rad;
      const a=Math.sin(dLat/2)**2+Math.cos(previous.lat*rad)*Math.cos(point.lat*rad)*Math.sin(dLon/2)**2;
      distanceKm+=6371*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
    }
    const activity=payload.activity==='bike'?'bike':payload.activity==='run'?'run':'walk';
    const speedKmh=activity==='bike'?18:activity==='run'?8:4.5;
    const durationSeconds=Math.max(60,Math.round(distanceKm/speedKmh*3600));
    return new Response(JSON.stringify({points,distanceKm:Number(distanceKm.toFixed(3)),durationSeconds,profile:activity==='bike'?'cycling':'walking',activity,offline:true}),{status:200,headers:{'content-type':'application/json'}});
  }catch{return null}
};
const offlineQueuedRouteResponse=(bodyText:string):Response|null=>{
  try{
    const payload=JSON.parse(bodyText) as OfflineRoutePayload|null;
    if(!payload||typeof payload!=='object'||Array.isArray(payload))return null;
    const fallbackKey=`offline:${Date.now()}-${Math.random().toString(36).slice(2,10)}`;
    const routeKey=typeof payload.routeKey==='string'&&payload.routeKey.trim()?payload.routeKey.trim():fallbackKey;
    const metadata:Record<string,unknown>={};
    if(payload.metadata&&typeof payload.metadata==='object'&&!Array.isArray(payload.metadata)){
      for(const [key,value] of Object.entries(payload.metadata)){
        if(typeof value==='string'&&(value.length>20000||value.startsWith('data:image/')))continue;
        metadata[key]=value;
      }
    }
    const queuedBody={...payload,routeKey,metadata};
    queueRouteWrite(appStorage,queuedBody);
    const plannerId=/^planner:(\d+)$/.exec(routeKey);
    const now=new Date().toISOString();
    const response={...queuedBody,id:plannerId?Number(plannerId[1]):Number(Date.now()),routeKey,name:typeof queuedBody.name==='string'&&queuedBody.name.trim()?queuedBody.name:"Yeni yürüyüş rotası",status:typeof queuedBody.status==='string'?queuedBody.status:"completed",routeMode:queuedBody.routeMode==='planned'?'planned':'recorded',completedAt:typeof queuedBody.completedAt==='string'?queuedBody.completedAt:now,createdAt:typeof queuedBody.createdAt==='string'?queuedBody.createdAt:now,points:Array.isArray(queuedBody.points)?queuedBody.points:[],elevationProfile:Array.isArray(queuedBody.elevationProfile)?queuedBody.elevationProfile:[],metadata,queuedOffline:true};
    return new Response(JSON.stringify(response),{status:201,headers:{'content-type':'application/json'}});
  }catch{return null}
};
const offlineEventCompletionResponse=(bodyText:string):Response|null=>{
  try{
    const payload=JSON.parse(bodyText) as {action?:unknown;event?:Record<string,unknown>|null};
    if(payload?.action!=="complete"||!payload.event||typeof payload.event!=="object"||Array.isArray(payload.event))return null;
    const eventId=Number(payload.event.id);
    const completedAt=typeof payload.event.completedAt==="string"?payload.event.completedAt:"";
    if(!Number.isSafeInteger(eventId)||eventId<=0||!Number.isFinite(Date.parse(completedAt)))return null;
    queueEventCompletion(appStorage,payload.event);
    return new Response(JSON.stringify({ok:true,eventId,completedAt,queuedOffline:true}),{status:200,headers:{'content-type':'application/json'}});
  }catch{return null}
};
export async function flushQueuedEventCompletions(){
  if(typeof navigator!=='undefined'&&navigator.onLine===false)return {synced:0,remaining:readPendingEventCompletions(appStorage).length};
  return flushPendingEventCompletions({
    storage:appStorage,
    send:async event=>{
      const headers=new Headers({'content-type':'application/json','x-connecttrail-request':'1'});
      try{
        const clubId=activeClubId();
        if(clubId)headers.set('x-connecttrail-club-id',clubId);
      }catch{}
      try{
        const response=await fetch('/api/events',{method:'POST',headers,body:JSON.stringify({action:'complete',event})});
        return {ok:response.ok,status:response.status};
      }catch{return {ok:false}}
    },
  });
}
export async function flushQueuedRouteWrites(){
  if(typeof navigator!=='undefined'&&navigator.onLine===false)return {synced:0,remaining:readPendingRouteWrites(appStorage).length+readPendingEventCompletions(appStorage).length};
  const [routes,events]=await Promise.all([flushRouteQueue(),flushQueuedEventCompletions()]);
  return {synced:routes.synced+events.synced,remaining:routes.remaining+events.remaining};
}
async function flushRouteQueue(){
  return flushPendingRouteWrites({
    storage:appStorage,
    send:async body=>{
      const headers=new Headers({'content-type':'application/json','x-connecttrail-request':'1'});
      try{
        const clubId=activeClubId();
        if(clubId)headers.set('x-connecttrail-club-id',clubId);
      }catch{}
      try{
        const response=await fetch('/api/routes',{method:'POST',headers,body:JSON.stringify(body)});
        return {ok:response.ok,status:response.status};
      }catch{return {ok:false}}
    },
  });
}
export function apiFetch(input:RequestInfo|URL,init?:RequestInit){const headers=new Headers(init?.headers);const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;const method=(init?.method||'GET').toUpperCase();let body=init?.body;if(url.startsWith('/api/')){try{headers.set('x-connecttrail-request','1');const clubId=activeClubId();if(clubId)headers.set('x-connecttrail-club-id',clubId)}catch{}}const isRoutePost=url.startsWith('/api/routes')&&method==='POST';const isWalkingRoute=url.startsWith('/api/walking-route')&&method==='POST';const isEventPost=url.startsWith('/api/events')&&method==='POST';if(isRoutePost&&typeof body==='string'){try{const payload=JSON.parse(body);if(payload&&typeof payload==='object'&&!Array.isArray(payload)){const metadata=payload.metadata&&typeof payload.metadata==='object'&&!Array.isArray(payload.metadata)?payload.metadata as Record<string,unknown>:{};if(!metadata.mapLayer)metadata.mapLayer=readRoutePlannerMapLayer();payload.metadata=metadata;body=JSON.stringify(payload)}}catch{}}const synthesizeOffline=()=>{if(typeof body!=='string')return null;if(isRoutePost)return offlineQueuedRouteResponse(body);if(isWalkingRoute)return offlineWalkingRouteResponse(body);if(isEventPost)return offlineEventCompletionResponse(body);return null};const abortError=()=>{const error=new Error('Aborted');error.name='AbortError';return error};if(init?.signal?.aborted)return Promise.reject(abortError());const offline=typeof navigator!=='undefined'&&navigator.onLine===false;if(offline){const immediate=synthesizeOffline();if(immediate)return Promise.resolve(immediate)}const request=fetch(input,{...init,headers,...(body!==undefined?{body}: {})}).then(response=>{if(isRoutePost&&response.ok){response.clone().json().then((data:unknown)=>rememberRouteMapLayer(data,readRoutePlannerMapLayer())).catch(()=>{})}return response}).catch(error=>{if(error&&typeof error==='object'&&'name' in error&&error.name==='AbortError')throw error;if(init?.signal?.aborted)throw abortError();const fallback=synthesizeOffline();if(fallback)return fallback;throw error});return request}

export async function readClubProfileSaveResponse(response:Response,expected?:Record<string,unknown>):Promise<{name:string;[key:string]:unknown}>{
  if(!response.headers.get('content-type')?.toLowerCase().includes('application/json')){
    throw new Error('Kulüp bilgileri kaydedilemedi. Site kayıt yanıtı yerine bir giriş veya hata sayfası gönderdi. Sayfayı yenileyip tekrar giriş yapın, ardından yeniden kaydedin.');
  }
  const data=await response.json().catch(()=>null) as {name?:unknown;error?:unknown}|null;
  if(!response.ok)throw new Error(typeof data?.error==='string'?data.error:'Kulüp bilgileri kaydedilemedi. Lütfen tekrar deneyin.');
  if(typeof data?.name!=='string'||!data.name.trim())throw new Error('Kulüp bilgileri sunucuda doğrulanamadı. Lütfen yeniden deneyin.');
  if(expected){
    const fields=['name','managerName','description','phone','email','country','province','district','instagram','facebook'];
    if(fields.some(field=>String((data as Record<string,unknown>)[field]??'')!==String(expected[field]??''))){
      throw new Error('Kulüp bilgilerinin tamamı sunucuya kaydedilemedi. Girdiğiniz bilgiler taslakta korunuyor.');
    }
  }
  return data as {name:string;[key:string]:unknown};
}
