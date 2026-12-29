import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {allowRequestShared} from "../../rate-limit";

type UserPreferences={participantAlerts?:Record<string,boolean>;consents?:Record<string,boolean>;readAnnouncements?:Array<string|number>;dismissedHistoryRoutes?:number[];updatedAt?:string};
const noStore={"cache-control":"no-store"};
const allowedKeys:Record<string,true>={participantAlerts:true,consents:true,readAnnouncements:true,dismissedHistoryRoutes:true};
async function runtime(){const {env}=await import("cloudflare:workers");return env as unknown as {DB?:D1Database}}

function sanitize(input:unknown):UserPreferences{
  if(!input||typeof input!=="object"||Array.isArray(input))throw new IdentityError("Tercih verisi geçersiz.",400);
  const source=input as Record<string,unknown>;const clean:UserPreferences={};
  for(const key of Object.keys(source)){
    if(!Object.prototype.hasOwnProperty.call(allowedKeys,key))continue;
    const value=source[key];
    if(key==="participantAlerts"||key==="consents"){
      if(!value||typeof value!=="object"||Array.isArray(value))continue;
      const map:Record<string,boolean>={};
      for(const [name,enabled] of Object.entries(value as Record<string,unknown>)){
        if(!/^[a-zA-Z0-9_-]{1,40}$/.test(name)||typeof enabled!=="boolean")continue;
        map[name]=enabled;
      }
      (clean as Record<string,unknown>)[key]=map;
    }else if(key==="readAnnouncements"){
      if(!Array.isArray(value))continue;
      clean.readAnnouncements=[...new Set(value.filter(item=>(typeof item==="string"&&item.length<=200)||(typeof item==="number"&&Number.isFinite(item))).slice(0,500))];
    }else if(key==="dismissedHistoryRoutes"){
      if(!Array.isArray(value))continue;
      clean.dismissedHistoryRoutes=[...new Set(value.filter((item):item is number=>typeof item==="number"&&Number.isFinite(item)).slice(0,500))];
    }
  }
  if(JSON.stringify(clean).length>64*1024)throw new IdentityError("Tercih verisi boyut sınırını aşıyor.",413);
  return clean;
}

export async function GET(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new IdentityError("Tercihlerinize şu anda ulaşılamıyor.",503);
    const row=await env.DB.prepare("SELECT payload_json FROM user_preferences WHERE user_id=?").bind(identity.id).first<{payload_json:string}>();
    let preferences:UserPreferences={};
    if(row){try{const parsed=JSON.parse(row.payload_json);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))preferences=parsed as UserPreferences}catch{/* Bozuk kayıt boş kabul edilir. */}}
    return Response.json({preferences},{headers:noStore});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new IdentityError("Tercihleriniz kaydedilemedi.",503);
    if(!(await allowRequestShared(env.DB,`user-preferences-write:${identity.id}`,120,60_000)))throw new IdentityError("Çok fazla tercih güncelleme isteği yapıldı.",429);
    const length=Number(request.headers.get("content-length")||0);if(length>128*1024)throw new IdentityError("İstek boyut sınırını aşıyor.",413);
    const body=await request.json() as {preferences?:unknown};
    const patch=sanitize(body.preferences);
    const row=await env.DB.prepare("SELECT payload_json FROM user_preferences WHERE user_id=?").bind(identity.id).first<{payload_json:string}>();
    let existing:Record<string,unknown>={};
    if(row){try{const parsed=JSON.parse(row.payload_json);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))existing=parsed as Record<string,unknown>}catch{/* Bozuk kayıt sıfırlanır. */}}
    const now=new Date().toISOString();const next={...existing,...patch,updatedAt:now};
    await env.DB.prepare("INSERT INTO user_preferences (user_id,payload_json,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at").bind(identity.id,JSON.stringify(next),now).run();
    return Response.json({ok:true,preferences:next},{headers:noStore});
  }catch(error){return identityFailure(error)}
}
