import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {encryptClubIdentity,decryptClubIdentity} from "../../club-data-security";
import {allowRequestShared} from "../../rate-limit";

type HealthPayload={eventName?:string;participantName?:string;hasCondition?:boolean;conditions?:string[];conditionNote?:string;allergies?:string[];allergyNote?:string;medicine?:string;medicineLocation?:string;emergencyInstruction?:string;emergencyContact?:string;consentProcess?:boolean;consentShare?:boolean;updatedAt?:string};
const noStore={"cache-control":"no-store"};
async function runtime(){const {env}=await import("cloudflare:workers");return env as unknown as {DB?:D1Database;CLUB_DATA_ENCRYPTION_KEY?:string}}
async function secret(){const env=await runtime();if(!env.CLUB_DATA_ENCRYPTION_KEY)throw new IdentityError("Sağlık bilgisi şu anda kaydedilemiyor.",503);return env.CLUB_DATA_ENCRYPTION_KEY}

function cleanList(value:unknown){return Array.isArray(value)?value.filter(item=>typeof item==="string").map(item=>item.trim().slice(0,120)).filter(Boolean).slice(0,30):[]}
function cleanText(value:unknown,max=1000){return typeof value==="string"?value.trim().slice(0,max):""}
function sanitize(input:unknown):HealthPayload{
  if(!input||typeof input!=="object"||Array.isArray(input))throw new IdentityError("Sağlık bilgisi verisi geçersiz.",400);
  const source=input as Record<string,unknown>;
  if(typeof source.hasCondition!=="boolean")throw new IdentityError("Sağlık durumu alanı gerekli.",400);
  const payload:HealthPayload={eventName:cleanText(source.eventName,200),participantName:cleanText(source.participantName,120),hasCondition:source.hasCondition,conditions:cleanList(source.conditions),conditionNote:cleanText(source.conditionNote),allergies:cleanList(source.allergies),allergyNote:cleanText(source.allergyNote),medicine:cleanText(source.medicine),medicineLocation:cleanText(source.medicineLocation),emergencyInstruction:cleanText(source.emergencyInstruction),emergencyContact:cleanText(source.emergencyContact,200),consentProcess:source.consentProcess===true,consentShare:source.consentShare===true,updatedAt:new Date().toISOString()};
  if(JSON.stringify(payload).length>16*1024)throw new IdentityError("Sağlık bilgisi boyut sınırını aşıyor.",413);
  return payload;
}

export async function GET(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new IdentityError("Sağlık bilgisine şu anda ulaşılamıyor.",503);
    const eventId=Math.trunc(Number(new URL(request.url).searchParams.get("eventId")));
    if(!Number.isFinite(eventId)||eventId<=0)throw new IdentityError("Etkinlik bilgisi gerekli.",400);
    const row=await env.DB.prepare("SELECT payload_ciphertext FROM member_health WHERE user_id=? AND event_id=?").bind(identity.id,eventId).first<{payload_ciphertext:string}>();
    if(!row)return Response.json({health:null},{headers:noStore});
    const decrypted=await decryptClubIdentity(row.payload_ciphertext,await secret());
    let health:HealthPayload|null=null;
    try{const parsed=JSON.parse(decrypted);if(parsed&&typeof parsed==="object")health=parsed as HealthPayload}catch{/* Bozuk kayıt yok kabul edilir. */}
    return Response.json({health},{headers:noStore});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();const db=env.DB;if(!db)throw new IdentityError("Sağlık bilgisi şu anda kaydedilemiyor.",503);
    if(!(await allowRequestShared(db,`health-info-write:${identity.id}`,30,60_000)))throw new IdentityError("Çok fazla sağlık bilgisi güncelleme isteği yapıldı.",429);
    const length=Number(request.headers.get("content-length")||0);if(length>64*1024)throw new IdentityError("İstek boyut sınırını aşıyor.",413);
    const body=await request.json() as {eventId?:number;health?:unknown};
    const eventId=Math.trunc(Number(body.eventId));
    if(!Number.isFinite(eventId)||eventId<=0)throw new IdentityError("Etkinlik bilgisi gerekli.",400);
    const payload=sanitize(body.health);
    const ciphertext=await encryptClubIdentity(JSON.stringify(payload),await secret());
    const now=new Date().toISOString();
    await db.prepare("INSERT INTO member_health (user_id,event_id,payload_ciphertext,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,event_id) DO UPDATE SET payload_ciphertext=excluded.payload_ciphertext,updated_at=excluded.updated_at").bind(identity.id,eventId,ciphertext,now).run();
    return Response.json({ok:true,health:payload},{headers:noStore});
  }catch(error){return identityFailure(error)}
}
