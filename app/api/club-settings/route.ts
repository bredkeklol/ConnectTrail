import {getClubAccess,clubAccessFailure,ClubAccessError} from "../../club-access-server";
import {allowRequestShared} from "../../rate-limit";

type ClubSettings={twoFactor?:boolean;criticalApproval?:boolean;retentionDays?:string;manager?:string;managerAssistant?:string;updatedAt?:string};
const noStore={"cache-control":"no-store"};
const retentionOptions:Record<string,true>={"7":true,"30":true,"90":true,"0":true};

function sanitize(input:unknown):ClubSettings{
  if(!input||typeof input!=="object"||Array.isArray(input))throw new ClubAccessError("Güvenlik ayarı verisi geçersiz.",400);
  const source=input as Record<string,unknown>;const clean:ClubSettings={};
  if(typeof source.twoFactor==="boolean")clean.twoFactor=source.twoFactor;
  if(typeof source.criticalApproval==="boolean")clean.criticalApproval=source.criticalApproval;
  if(typeof source.retentionDays==="string"&&Object.prototype.hasOwnProperty.call(retentionOptions,source.retentionDays))clean.retentionDays=source.retentionDays;
  if(typeof source.manager==="string")clean.manager=source.manager.trim().slice(0,120);
  if(typeof source.managerAssistant==="string")clean.managerAssistant=source.managerAssistant.trim().slice(0,120);
  return clean;
}

export async function GET(request:Request){
  try{
    const access=await getClubAccess(request);const manager=access.role==="owner"||access.role==="assistant";
    if(!manager)throw new ClubAccessError("Güvenlik ayarlarını görüntüleme yetkiniz yok.",403);
    const row=await access.db.prepare("SELECT payload_json FROM club_settings WHERE club_id=?").bind(access.clubId).first<{payload_json:string}>();
    let settings:ClubSettings={};
    if(row){try{const parsed=JSON.parse(row.payload_json);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))settings=parsed as ClubSettings}catch{/* Bozuk kayıt boş kabul edilir. */}}
    return Response.json({settings},{headers:noStore});
  }catch(error){return clubAccessFailure(error)}
}

export async function POST(request:Request){
  try{
    const access=await getClubAccess(request);const manager=access.role==="owner"||access.role==="assistant";
    if(!manager)throw new ClubAccessError("Güvenlik ayarlarını değiştirme yetkiniz yok.",403);
    if(!(await allowRequestShared(access.db,`club-settings-write:${access.userId}`,60,60_000)))throw new ClubAccessError("Çok fazla ayar güncelleme isteği yapıldı.",429);
    const length=Number(request.headers.get("content-length")||0);if(length>64*1024)throw new ClubAccessError("İstek boyut sınırını aşıyor.",413);
    const body=await request.json() as {settings?:unknown};
    const patch=sanitize(body.settings);
    const row=await access.db.prepare("SELECT payload_json FROM club_settings WHERE club_id=?").bind(access.clubId).first<{payload_json:string}>();
    let existing:Record<string,unknown>={};
    if(row){try{const parsed=JSON.parse(row.payload_json);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))existing=parsed as Record<string,unknown>}catch{/* Bozuk kayıt sıfırlanır. */}}
    const now=new Date().toISOString();const next={...existing,...patch,updatedAt:now};
    await access.db.prepare("INSERT INTO club_settings (club_id,payload_json,updated_at) VALUES (?,?,?) ON CONFLICT(club_id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at").bind(access.clubId,JSON.stringify(next),now).run();
    return Response.json({ok:true,settings:next},{headers:noStore});
  }catch(error){return clubAccessFailure(error)}
}
