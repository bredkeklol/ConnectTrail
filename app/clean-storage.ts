import { SUPABASE_SESSION_KEY } from './supabase-auth';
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
export function activeClubId(){return appStorage.getItem(ACTIVE_CLUB_KEY)||''}
export function setActiveClubId(id:string){if(id)appStorage.setItem(ACTIVE_CLUB_KEY,id);else appStorage.removeItem(ACTIVE_CLUB_KEY)}
export function currentProfileName(){try{return JSON.parse(appStorage.getItem('patikayolcusu-participant-profile')||'{}').name||''}catch{return ''}}
const readRoutePlannerMapLayer=()=>{try{const value=appStorage.getItem('connecttrail-route-planner-layer');return value==='map'||value==='satellite'||value==='terrain'?value:'satellite'}catch{return 'satellite'}};
const rememberRouteMapLayer=(data:unknown,fallback:string)=>{try{if(!data||typeof data!=='object')return;const record=data as Record<string,unknown>;const metadata=record.metadata&&typeof record.metadata==='object'&&!Array.isArray(record.metadata)?record.metadata as Record<string,unknown>:{};const raw=metadata.mapLayer??record.mapLayer??fallback;const layer=raw==='map'||raw==='standard'||raw==='satellite'||raw==='terrain'?raw:'satellite';const layers=JSON.parse(appStorage.getItem('connecttrail-route-map-layers')||'{}') as Record<string,string>;if(typeof record.routeKey==='string'&&record.routeKey)layers[record.routeKey]=layer;if(typeof record.id==='number'||typeof record.id==='string')layers[String(record.id)]=layer;appStorage.setItem('connecttrail-route-map-layers',JSON.stringify(layers))}catch{}};
export function apiFetch(input:RequestInfo|URL,init?:RequestInit){const headers=new Headers(init?.headers);const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;const method=(init?.method||'GET').toUpperCase();let body=init?.body;if(url.startsWith('/api/')){try{const token=JSON.parse(window.localStorage.getItem(SUPABASE_SESSION_KEY)||'{}').access_token;if(token)headers.set('authorization',`Bearer ${token}`);const clubId=activeClubId();if(clubId)headers.set('x-connecttrail-club-id',clubId)}catch{}}if(url.startsWith('/api/routes')&&method==='POST'&&typeof body==='string'){try{const payload=JSON.parse(body);if(payload&&typeof payload==='object'&&!Array.isArray(payload)){const metadata=payload.metadata&&typeof payload.metadata==='object'&&!Array.isArray(payload.metadata)?payload.metadata as Record<string,unknown>:{};if(!metadata.mapLayer)metadata.mapLayer=readRoutePlannerMapLayer();payload.metadata=metadata;body=JSON.stringify(payload)}}catch{}}const request= fetch(input,{...init,headers,...(body!==undefined?{body}: {})});if(url.startsWith('/api/routes')&&method==='POST'){request.then(response=>{if(!response.ok)return;response.clone().json().then((data:unknown)=>rememberRouteMapLayer(data,readRoutePlannerMapLayer())).catch(()=>{})}).catch(()=>{})}return request}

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
