import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {getClubAccess,clubAccessFailure,ClubAccessError} from "../../club-access-server";
import {archivePastEvent,istanbulToday} from "../../past-event-archive";
import {canAccessEvent,visibleEventCondition} from "../../event-access";
import {applyEventRetentionOnComplete} from "../../live-retention";
import {allowRequestShared,clientIp} from "../../rate-limit";

type StoredEvent={id?:unknown;published?:unknown;leadGuide?:unknown;leadGuideUserId?:unknown;[key:string]:unknown};
type StaffEvent=StoredEvent&{published?:unknown;cancelledAt?:unknown;completedAt?:unknown;leadGuide?:unknown;leadGuideUserId?:unknown};

function publicEvent(event:StoredEvent,clubId:string){
  return {
    id:event.id, clubId, name:event.name, date:event.date, rawDate:event.rawDate, time:event.time,
    point:event.point, capacity:event.capacity, feeAmount:event.feeAmount, feePayment:event.feePayment,
    route:event.route, routePoints:event.routePoints, routeDistanceKm:event.routeDistanceKm,
    routeType:event.routeType, durationMinutes:event.durationMinutes, leadGuide:event.leadGuide,
    sweepGuide:event.sweepGuide, leadGuideUserId:event.leadGuideUserId, sweepGuideUserId:event.sweepGuideUserId, published:event.published!==false, publishedAt:event.publishedAt,
    cancelledAt:event.cancelledAt, cancellationReason:event.cancellationReason, completedAt:event.completedAt, liveStartedAt:event.liveStartedAt,
    photos:event.photos, coverPhotoId:event.coverPhotoId,
  };
}

async function getDb(){
  const {env}=await import("cloudflare:workers");
  if(!env.DB)throw new Error("D1 binding DB is unavailable");
  return env.DB;
}

type EventNotice={id:string;title:string;message:string;sentAt:string;recipients:number;recipientName?:string;eventId:number;eventName:string;kind:"announcement"|"assignment"|"approval"|"capacity"};

async function saveEventNotice(db:D1Database,clubId:string,notice:EventNotice,createdBy:string,targetUserId:string|null=null){
  const now=new Date().toISOString();
  await db.prepare("INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?, 'announcement', ?, ?, NULL, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,target_user_id=excluded.target_user_id,updated_at=excluded.updated_at WHERE club_records_clean_v535.club_id=excluded.club_id")
    .bind(notice.id,clubId,JSON.stringify(notice),targetUserId,createdBy,now,now).run();
}

async function resolveGuideUserId(db:D1Database,clubId:string,explicit:unknown,name:unknown){
  const given=String(explicit||"").trim();
  if(given)return given;
  const guideName=String(name||"").trim();
  if(!guideName)return "";
  const guide=await db.prepare("SELECT target_user_id FROM club_records_clean_v535 WHERE club_id=? AND kind='guide' AND target_user_id IS NOT NULL AND lower(trim(json_extract(payload_json,'$.name')))=lower(trim(?)) LIMIT 1").bind(clubId,guideName).first<{target_user_id:string|null}>();
  if(guide?.target_user_id)return guide.target_user_id;
  const profile=await db.prepare("SELECT target_user_id FROM club_records_clean_v535 WHERE club_id=? AND kind='member_profile' AND target_user_id IS NOT NULL AND lower(trim(json_extract(payload_json,'$.name')))=lower(trim(?)) LIMIT 1").bind(clubId,guideName).first<{target_user_id:string|null}>();
  if(profile?.target_user_id)return profile.target_user_id;
  const membership=await db.prepare("SELECT m.user_id FROM club_memberships m LEFT JOIN club_profiles p ON p.id=m.club_id WHERE m.club_id=? AND m.status='active' AND (lower(trim(COALESCE(p.manager_name,'')))=lower(trim(?)) OR lower(trim(m.email))=lower(trim(?))) LIMIT 1").bind(clubId,guideName,guideName).first<{user_id:string|null}>();
  return membership?.user_id||"";
}

async function saveEventPublishNotices(db:D1Database,clubId:string,event:StoredEvent,eventId:number,createdBy:string,publishedAt:string){
  const name=String(event.name||"");const date=String(event.date||"");const time=String(event.time||"");
  const base=`event:${clubId}:${eventId}`;
  const noticeId=`${base}:published`;
  const existingRow=await db.prepare("SELECT payload_json FROM club_records_clean_v535 WHERE id=? AND club_id=? AND kind='announcement'").bind(noticeId,clubId).first<{payload_json:string}>();
  let existingSentAt="";
  if(existingRow){try{const parsed=JSON.parse(existingRow.payload_json) as {sentAt?:unknown};existingSentAt=String(parsed.sentAt||"")}catch{}}
  const sentAt=existingSentAt||publishedAt;
  const notice:EventNotice={id:noticeId,title:event.cancelledAt?"Etkinlik iptal edildi":"Yeni etkinlik yayınlandı",message:event.cancelledAt?`${name} etkinliği iptal edildi. İptal nedeni: ${String(event.cancellationReason||"Belirtilmedi")}.`:`${name} · ${date} · ${time}. Etkinlik ayrıntılarını inceleyip katılım durumunuzu bildirebilirsiniz.`,sentAt,recipients:Math.max(0,Number(event.capacity)||0),eventId,eventName:name,kind:"announcement"};
  await saveEventNotice(db,clubId,notice,createdBy);
  const leadUserId=await resolveGuideUserId(db,clubId,event.leadGuideUserId,event.leadGuide);
  const sweepUserId=await resolveGuideUserId(db,clubId,event.sweepGuideUserId,event.sweepGuide);
  if(leadUserId&&event.leadGuide){
    await saveEventNotice(db,clubId,{id:`${base}:assign:lead:${leadUserId}`,title:"Rehber olarak atandınız",message:`${name} yürüyüşünde rehber olarak atandınız. ${date} · ${time}. Yürüyüşü etkinlik günü Canlı haritadan başlatabilirsiniz.`,sentAt:publishedAt,recipients:1,recipientName:String(event.leadGuide||""),eventId,eventName:name,kind:"assignment"},createdBy,leadUserId);
  }
  if(sweepUserId&&event.sweepGuide){
    await saveEventNotice(db,clubId,{id:`${base}:assign:sweep:${sweepUserId}`,title:"Artçı olarak atandınız",message:`${name} yürüyüşünde artçı rehber olarak atandınız. ${date} · ${time}. Ana rehber yürüyüşü başlattığında canlı takip ekranınız açılacaktır.`,sentAt:publishedAt,recipients:1,recipientName:String(event.sweepGuide||""),eventId,eventName:name,kind:"assignment"},createdBy,sweepUserId);
  }
}

async function eventPermissions(db:D1Database,clubId:string,event:StaffEvent,identity:{id:string;email:string}){
  const membership=await db.prepare("select role from club_memberships where club_id=? and (user_id=? or lower(email)=?) and status='active'").bind(clubId,identity.id,identity.email.trim().toLowerCase()).first<{role:string}>();
  const manager=membership?.role==="owner"||membership?.role==="assistant";
  // Only the account id bound at publish time grants guide authority. Names
  // are user-editable and must never be used for authorization.
  const assignedLead=Boolean(event.leadGuideUserId&&String(event.leadGuideUserId)===identity.id);
  return {manager,assignedLead};
}

const EVENT_TEXT_LIMITS:Record<string,number>={name:160,date:80,rawDate:32,time:40,point:160,feePayment:80,route:400,routeType:40,leadGuide:120,sweepGuide:120,publishedAt:40,liveStartedAt:40,cancelledAt:40,cancellationReason:240,completedAt:40,editedAt:40,capacityFullNotifiedAt:40,clonedFrom:240,coverPhotoId:120,archiveCoverPhotoId:120,archivedAt:40};
const EVENT_PHOTO_LIMITS:Record<string,number>={id:120,key:300,url:600,name:200,caption:300,uploadedAt:40};

function safeEventText(value:unknown,max:number){return typeof value==="string"?value.slice(0,max):undefined}
function sanitizeEventPhotos(value:unknown){
  if(!Array.isArray(value))return undefined;
  return value.slice(0,30).flatMap(item=>{
    if(!item||typeof item!=="object"||Array.isArray(item))return [];
    const source=item as Record<string,unknown>;const photo:Record<string,unknown>={};
    for(const [key,limit] of Object.entries(EVENT_PHOTO_LIMITS)){
      const text=safeEventText(source[key],limit);
      if(text!==undefined)photo[key]=text;
    }
    return Object.keys(photo).length?[photo]:[];
  });
}
function sanitizeRoutePoints(value:unknown){
  if(!Array.isArray(value))return undefined;
  const points:Array<{lat:number;lon:number;ele?:number;breakBefore?:boolean}>=[];
  for(const item of value){
    if(points.length>=4000)break;
    if(!item||typeof item!=="object"||Array.isArray(item))continue;
    const p=item as Record<string,unknown>;
    if(typeof p.lat!=="number"||!Number.isFinite(p.lat)||Math.abs(p.lat)>90)continue;
    if(typeof p.lon!=="number"||!Number.isFinite(p.lon)||Math.abs(p.lon)>180)continue;
    const point:{lat:number;lon:number;ele?:number;breakBefore?:boolean}={lat:p.lat,lon:p.lon};
    if(typeof p.ele==="number"&&Number.isFinite(p.ele))point.ele=p.ele;
    if(p.breakBefore===true)point.breakBefore=true;
    points.push(point);
  }
  return points;
}
function sanitizeStoredEvent(raw:StoredEvent,clubId:string,leadGuideUserId:string,sweepGuideUserId:string):StoredEvent{
  const source=raw as Record<string,unknown>;
  const clean:Record<string,unknown>={id:Number(source.id),clubId};
  for(const [key,limit] of Object.entries(EVENT_TEXT_LIMITS)){
    const text=safeEventText(source[key],limit);
    if(text!==undefined)clean[key]=text;
  }
  const capacity=source.capacity;
  if(typeof capacity==="string")clean.capacity=capacity.slice(0,20);else if(typeof capacity==="number"&&Number.isFinite(capacity))clean.capacity=String(capacity);
  if(typeof source.published==="boolean")clean.published=source.published;
  if(typeof source.archiveWorkingCopy==="boolean")clean.archiveWorkingCopy=source.archiveWorkingCopy;
  if(typeof source.routeDistanceKm==="number"&&Number.isFinite(source.routeDistanceKm))clean.routeDistanceKm=Math.max(0,source.routeDistanceKm);
  if(typeof source.feeAmount==="number"&&Number.isFinite(source.feeAmount))clean.feeAmount=Math.max(0,source.feeAmount);
  if(typeof source.durationMinutes==="number"&&Number.isFinite(source.durationMinutes))clean.durationMinutes=Math.max(0,source.durationMinutes);
  if(typeof source.archiveSourceId==="number"&&Number.isSafeInteger(source.archiveSourceId))clean.archiveSourceId=source.archiveSourceId;
  const points=sanitizeRoutePoints(source.routePoints);if(points!==undefined)clean.routePoints=points;
  const photos=sanitizeEventPhotos(source.photos);if(photos!==undefined)clean.photos=photos;
  const archivePhotos=sanitizeEventPhotos(source.archivePhotos);if(archivePhotos!==undefined)clean.archivePhotos=archivePhotos;
  if(leadGuideUserId)clean.leadGuideUserId=leadGuideUserId;else delete clean.leadGuideUserId;
  if(sweepGuideUserId)clean.sweepGuideUserId=sweepGuideUserId;else delete clean.sweepGuideUserId;
  // responses are local UI state and are never persisted inside shared events.
  delete clean.responses;
  return clean as StoredEvent;
}

async function resolveOrVerifyGuideUserId(db:D1Database,clubId:string,explicit:unknown,name:unknown){
  const guideName=String(name||"").trim();
  if(guideName){
    const resolved=await resolveGuideUserId(db,clubId,"",guideName);
    if(resolved)return resolved;
  }
  const given=String(explicit||"").trim();
  if(!given)return "";
  const row=await db.prepare(`SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM club_memberships WHERE club_id=? AND status='active' AND (user_id=? OR lower(email)=lower(?)))
    OR EXISTS (SELECT 1 FROM club_records_clean_v535 WHERE club_id=? AND kind IN ('guide','member_profile') AND target_user_id=?) LIMIT 1`).bind(clubId,given,given,clubId,given).first<{ok:number}>();
  return row?.ok?given:"";
}

export async function GET(request:Request){
  try{
    const identity=await getIdentity(request);
    const db=await getDb();
    const scope=new URL(request.url).searchParams.get("scope");
    if(scope==="mine"){
      const condition=visibleEventCondition("e",identity);
      const result=await db.prepare(`select r.event_id as eventId,r.name,r.status,r.approved from event_responses r join shared_events e on e.id=r.event_id where r.user_id=? and ${condition.sql} order by r.updated_at desc`).bind(identity.id,...condition.params).all();
      return Response.json(result.results||[],{headers:{"cache-control":"no-store"}});
    }
    if(scope==="manager"){
      const access=await getClubAccess(request);
      const clubManager=access.role==="owner"||access.role==="assistant";
      if(clubManager){
        const result=await db.prepare("select r.event_id as eventId,r.user_id as userId,r.name,r.status,r.approved from event_responses r join shared_events e on e.id=r.event_id where e.club_id=? order by r.updated_at desc").bind(access.clubId).all();
        return Response.json(result.results||[],{headers:{"cache-control":"no-store"}});
      }
      const assigned=await db.prepare("select id from shared_events where club_id=? and json_extract(payload_json,'$.leadGuideUserId')=? and json_extract(payload_json,'$.published')=1 and json_extract(payload_json,'$.cancelledAt') is null and json_extract(payload_json,'$.completedAt') is null").bind(access.clubId,identity.id).all<{id:number}>();
      const assignedIds=(assigned.results||[]).map(row=>Number(row.id)).filter(Number.isSafeInteger);
      if(!assignedIds.length)throw new ClubAccessError("Katılım listesini yalnızca kulüp yöneticisi veya atanmış ana rehber görüntüleyebilir.",403);
      const placeholders=assignedIds.map(()=>"?").join(",");
      const result=await db.prepare(`select r.event_id as eventId,r.user_id as userId,r.name,r.status,r.approved from event_responses r where r.event_id in (${placeholders}) order by r.updated_at desc`).bind(...assignedIds).all();
      return Response.json(result.results||[],{headers:{"cache-control":"no-store"}});
    }
    if(scope==="manager-events"){
      const access=await getClubAccess(request);
      if(access.role!=="owner"&&access.role!=="assistant")throw new ClubAccessError("Yayımlanmış kulüp etkinliklerini yalnızca kulüp yöneticisi görüntüleyebilir.",403);
      const result=await access.db.prepare("select id,club_id,payload_json from shared_events where club_id=? and id>0 order by updated_at desc").bind(access.clubId).all<{id:number;club_id:string;payload_json:string}>();
      const events=[] as Array<StoredEvent & {clubId:string}>;
      for(const row of result.results||[]){if(!Number.isSafeInteger(row.id)||row.id<=0)continue;try{events.push({...JSON.parse(row.payload_json) as StoredEvent,id:row.id,clubId:row.club_id})}catch{}}
      return Response.json(events,{headers:{"cache-control":"no-store"}});
    }
    const condition=visibleEventCondition("e",identity);
    const result=await db.prepare(`select e.id,e.club_id,e.payload_json from shared_events e where ${condition.sql} order by e.updated_at desc`).bind(...condition.params).all<{id:number;club_id:string;payload_json:string}>();
    const today=istanbulToday(new Date());const now=new Date().toISOString();
    const events=[] as ReturnType<typeof publicEvent>[];
    const archiveUpdates:D1PreparedStatement[]=[];
    for(const row of result.results||[]){
      if(!Number.isSafeInteger(row.id)||row.id<=0)continue;
      let original:StoredEvent;
      try{original=JSON.parse(row.payload_json) as StoredEvent}catch{continue}
      const event=archivePastEvent(original,today,now);
      if(event!==original)archiveUpdates.push(db.prepare("update shared_events set payload_json=?,updated_at=? where id=? and club_id=? and payload_json=?").bind(JSON.stringify(event),now,row.id,row.club_id,row.payload_json));
      events.push(publicEvent(event,row.club_id));
    }
    if(archiveUpdates.length)await db.batch(archiveUpdates);
    return Response.json(events,{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const contentLength=Number(request.headers.get("content-length")||0);
    if(contentLength>2*1024*1024)throw new ClubAccessError("Etkinlik isteği boyut sınırını aşıyor.",413);
    const {env}=await import("cloudflare:workers");
    if(!(await allowRequestShared(env.DB,`events-write:${clientIp(request)}`,120,60_000)))throw new ClubAccessError("Çok fazla etkinlik işlemi yapıldı. Lütfen kısa süre sonra deneyin.",429);
    const body=await request.json() as {events?:unknown;event?:unknown;action?:unknown;eventId?:unknown;status?:unknown;name?:unknown;userId?:unknown;reason?:unknown};
    if(body.action==="response"){
      const identity=await getIdentity(request);
      const eventId=Number(body.eventId);
      const status=body.status;
      if(!Number.isSafeInteger(eventId)||!['joining','thinking','not-joining'].includes(String(status)))throw new IdentityError("Geçersiz katılım yanıtı.",400);
      const db=await getDb();
      if(!(await canAccessEvent(db,eventId,identity)))throw new IdentityError("Bu etkinliğe erişim yetkiniz yok.",403);
      const exists=await db.prepare("select id,club_id,payload_json from shared_events where id=?").bind(eventId).first<{id:number;club_id:string;payload_json:string}>();
      if(!exists)throw new IdentityError("Etkinlik bulunamadı.",404);
      let eventData:StaffEvent={};try{eventData=JSON.parse(exists.payload_json) as StaffEvent}catch{}
      if(eventData.published!==true)throw new IdentityError("Etkinlik yayında değil.",409);
      if(eventData.cancelledAt||eventData.completedAt)throw new IdentityError("Etkinlik kapalı.",409);
      const name=String(body.name||identity.email.split('@')[0]).trim().slice(0,120)||identity.email;
      await db.prepare("insert into event_responses (event_id,user_id,name,status,approved,updated_at) values (?,?,?,?,0,?) on conflict(event_id,user_id) do update set name=excluded.name,status=excluded.status,approved=case when event_responses.status=excluded.status and event_responses.approved=1 and excluded.status='joining' then 1 else 0 end,updated_at=excluded.updated_at").bind(eventId,identity.id,name,String(status),new Date().toISOString()).run();
      const saved=await db.prepare("select status,approved from event_responses where event_id=? and user_id=?").bind(eventId,identity.id).first<{status:string;approved:number}>();
      return Response.json({ok:true,status:saved?.status||status,approved:saved?.approved===1},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="live-start"){
      const event=body.event as StoredEvent|null;
      const eventId=Number(event?.id);
      if(!event||!Number.isSafeInteger(eventId)||eventId<=0||event.published!==true||event.cancelledAt||event.completedAt)throw new ClubAccessError("Canlı yürüyüş için yayındaki etkinlik kaydı gerekli.",409);
      const identity=await getIdentity(request);
      const db=await getDb();
      const existing=await db.prepare('SELECT club_id,payload_json FROM shared_events WHERE id=?').bind(eventId).first<{club_id:string;payload_json:string}>();
      if(existing){
        if(event.clubId&&existing.club_id!==event.clubId)throw new ClubAccessError('Etkinlik numarası başka bir kulüpte kullanılıyor. Etkinliği yenileyip tekrar deneyin.',409);
        const persisted=JSON.parse(existing.payload_json) as StaffEvent;
        if(persisted.published!==true||persisted.cancelledAt||persisted.completedAt)throw new ClubAccessError("Etkinlik yayında olmadığı için canlı yürüyüş başlatılamadı.",409);
        const permissions=await eventPermissions(db,existing.club_id,persisted,identity);
        if(!permissions.manager&&!permissions.assignedLead)throw new ClubAccessError("Canlı yürüyüşü yalnızca kulüp yöneticisi veya atanmış ana rehber başlatabilir.",403);
        const liveStartedAt=String(persisted.liveStartedAt||new Date().toISOString());
        if(!persisted.liveStartedAt)await db.prepare("update shared_events set payload_json=?,updated_at=? where id=? and club_id=?").bind(JSON.stringify({...persisted,liveStartedAt}),liveStartedAt,eventId,existing.club_id).run();
        return Response.json({ok:true,eventId,ready:true,liveStartedAt},{headers:{"cache-control":"no-store"}});
      }
      const access=await getClubAccess(request);
      if(access.role!=="owner"&&access.role!=="assistant")throw new ClubAccessError("Bu hesapta kulüp yöneticisi yetkisi yok. Yetkili yönetici hesabıyla giriş yapın.",403);
      const now=new Date().toISOString();
      const leadUserId=await resolveOrVerifyGuideUserId(db,access.clubId,event.leadGuideUserId,event.leadGuide);
      const sweepUserId=await resolveOrVerifyGuideUserId(db,access.clubId,event.sweepGuideUserId,event.sweepGuide);
      const liveEvent={...sanitizeStoredEvent(event,access.clubId,leadUserId,sweepUserId),liveStartedAt:now};
      await db.prepare("insert into shared_events (id,club_id,payload_json,updated_at) values (?,?,?,?) on conflict(id) do update set payload_json=excluded.payload_json, updated_at=excluded.updated_at where shared_events.club_id=excluded.club_id").bind(eventId,access.clubId,JSON.stringify(liveEvent),now).run();
      const saved=await db.prepare("select club_id,payload_json from shared_events where id=?").bind(eventId).first<{club_id:string;payload_json:string}>();
      if(!saved||saved.club_id!==access.clubId)throw new ClubAccessError("Etkinliğin canlı kaydı doğrulanamadı. Yeniden deneyin.",503);
      const persisted=JSON.parse(saved.payload_json) as StoredEvent;
      if(persisted.published!==true||persisted.cancelledAt||persisted.completedAt)throw new ClubAccessError("Etkinlik yayında olmadığı için canlı yürüyüş başlatılamadı.",409);
      return Response.json({ok:true,eventId,ready:true,liveStartedAt:now},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="complete"){
      const identity=await getIdentity(request);
      const event=body.event as (StoredEvent&{completedAt?:unknown;routePoints?:unknown;routeDistanceKm?:unknown})|null;
      const eventId=Number(event?.id);
      const completedAt=String(event?.completedAt||"");
      if(!event||!Number.isSafeInteger(eventId)||eventId<=0||!completedAt||!Number.isFinite(Date.parse(completedAt)))throw new ClubAccessError("Tamamlanan etkinlik kaydı geçersiz.",400);
      const db=await getDb();
      const stored=await db.prepare("select club_id,payload_json from shared_events where id=?").bind(eventId).first<{club_id:string;payload_json:string}>();
      if(!stored)throw new ClubAccessError("Tamamlanan etkinlik sunucuda bulunamadı.",404);
      const requestedClub=request.headers.get("x-connecttrail-club-id")?.trim();
      if(requestedClub&&requestedClub!==stored.club_id)throw new ClubAccessError("Etkinlik seçili kulübe ait değil.",403);
      const existing=JSON.parse(stored.payload_json) as StoredEvent&{leadGuideUserId?:string;leadGuide?:string;routePoints?:unknown;name?:string;completedAt?:string};
      const permissions=await eventPermissions(db,stored.club_id,existing,identity);
      if(!permissions.manager&&!permissions.assignedLead)throw new ClubAccessError("Yürüyüşü yalnızca kulüp yöneticisi veya atanmış ana rehber sonlandırabilir.",403);
      if(existing.completedAt)return Response.json({ok:true,eventId,completedAt:existing.completedAt,alreadyCompleted:true},{headers:{"cache-control":"no-store"}});
      const routePoints=Array.isArray(event.routePoints)?event.routePoints.filter((point):point is {lat:number;lon:number;ele?:number;breakBefore?:boolean}=>Boolean(point&&typeof point==='object'&&Number.isFinite((point as {lat?:unknown}).lat)&&Math.abs(Number((point as {lat:number}).lat))<=90&&Number.isFinite((point as {lon?:unknown}).lon)&&Math.abs(Number((point as {lon:number}).lon))<=180)).slice(0,4000):null;
      const completed={...existing,published:false,completedAt,...(routePoints&&routePoints.length>1?{routePoints,route:`${existing.name||"Yürüyüş"} · canlı kaydedildi`}:{}),...(Number.isFinite(event.routeDistanceKm)?{routeDistanceKm:Number(event.routeDistanceKm)}:{})};
      const now=new Date().toISOString();
      await db.prepare("update shared_events set payload_json=?,updated_at=? where id=? and club_id=?").bind(JSON.stringify(completed),now,eventId,stored.club_id).run();
      await applyEventRetentionOnComplete(db,stored.club_id,eventId).catch(()=>undefined);
      return Response.json({ok:true,eventId,completedAt},{headers:{"cache-control":"no-store"}});
    }
    const access=await getClubAccess(request);
    if(access.role!=="owner"&&access.role!=="assistant")throw new ClubAccessError("Etkinlikleri yayınlama yetkiniz yok.",403);
    if(body.action==="publish"){
      const event=body.event as StoredEvent|null;
      const eventId=Number(event?.id);
      if(!event||!Number.isSafeInteger(eventId)||eventId<=0||event.published!==true||event.point==="Kişisel rota")throw new ClubAccessError("Yayınlanacak etkinlik kaydı geçersiz.",400);
      const db=await getDb();
      const existing=await db.prepare("SELECT club_id FROM shared_events WHERE id=?").bind(eventId).first<{club_id:string}>();
      if(existing&&existing.club_id!==access.clubId)throw new ClubAccessError("Etkinlik numarası başka bir kulüpte kullanılıyor. Etkinliği yenileyip tekrar deneyin.",409);
      const leadUserId=await resolveOrVerifyGuideUserId(db,access.clubId,event.leadGuideUserId,event.leadGuide);
      const sweepUserId=await resolveOrVerifyGuideUserId(db,access.clubId,event.sweepGuideUserId,event.sweepGuide);
      const published=sanitizeStoredEvent({...event,id:eventId,clubId:access.clubId,published:true,leadGuideUserId:leadUserId,sweepGuideUserId:sweepUserId},access.clubId,leadUserId,sweepUserId);
      published.published=true;
      const publishedAt=String(event.publishedAt||new Date().toISOString()).slice(0,40);
      await db.prepare("INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at WHERE shared_events.club_id=excluded.club_id").bind(eventId,access.clubId,JSON.stringify(published),publishedAt).run();
      const saved=await db.prepare("SELECT club_id,payload_json FROM shared_events WHERE id=?").bind(eventId).first<{club_id:string;payload_json:string}>();
      const storedPublished=saved?JSON.parse(saved.payload_json) as StoredEvent:null;
      if(!saved||saved.club_id!==access.clubId||storedPublished?.published!==true)throw new ClubAccessError("Etkinliğin yayın kaydı doğrulanamadı. Yeniden deneyin.",503);
      await saveEventPublishNotices(db,access.clubId,storedPublished,eventId,access.userId,publishedAt);
      return Response.json({ok:true,eventId,clubId:access.clubId},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="cancel"){
      const eventId=Number(body.eventId);
      const reason=String(body.reason||"").trim().slice(0,240);
      if(!Number.isSafeInteger(eventId)||!reason)throw new ClubAccessError("Etkinlik ve iptal nedeni gerekli.",400);
      const db=await getDb();
      const stored=await db.prepare("select payload_json from shared_events where id=? and club_id=?").bind(eventId,access.clubId).first<{payload_json:string}>();
      if(!stored)throw new ClubAccessError("Etkinlik bulunamadı.",404);
      const event=JSON.parse(stored.payload_json) as StoredEvent;
      if(event.cancelledAt)return Response.json({ok:true,alreadyCancelled:true});
      const cancelledAt=new Date().toISOString();
      const cancelled={...event,cancelledAt,cancellationReason:reason,published:false};
      await db.prepare("update shared_events set payload_json=?, updated_at=? where id=? and club_id=?")
        .bind(JSON.stringify(cancelled),cancelledAt,eventId,access.clubId).run();
      await db.prepare("DELETE FROM club_records_clean_v535 WHERE club_id=? AND id=? AND kind='announcement'").bind(access.clubId,`event:${access.clubId}:${eventId}:published`).run();
      await saveEventNotice(db,access.clubId,{id:`event:${access.clubId}:${eventId}:cancelled`,title:"Etkinlik iptal edildi",message:`${String(event.name||"")} etkinliği iptal edildi. İptal nedeni: ${reason}.`,sentAt:cancelledAt,recipients:Math.max(0,Number(event.capacity)||0),eventId,eventName:String(event.name||""),kind:"announcement"},access.userId);
      return Response.json({ok:true,cancelledAt});
    }
    if(body.action==="approve"){
      const eventId=Number(body.eventId);const userId=String(body.userId||"").trim();const name=String(body.name||"").trim();
      if(!Number.isSafeInteger(eventId)||(!userId&&!name))throw new ClubAccessError("Katılımcı bulunamadı.",400);
      const db=await getDb();
      const event=await db.prepare('SELECT payload_json FROM shared_events WHERE id=? AND club_id=?').bind(eventId,access.clubId).first<{payload_json:string}>();if(!event)throw new ClubAccessError('Etkinlik bulunamadı.',404);
      let targetUserId=userId;
      const eventData=JSON.parse(event.payload_json) as StoredEvent;
      if(!targetUserId){
        const matches=await db.prepare("select user_id from event_responses where event_id=? and name=?").bind(eventId,name).all<{user_id:string}>();
        const rows=matches.results||[];
        if(rows.length!==1)throw new ClubAccessError(rows.length?"Aynı isimde birden fazla katılımcı var. Kullanıcı kimliği gerekli.":"Katılımcı bulunamadı.",rows.length?409:404);
        targetUserId=rows[0].user_id;
      }
      const now=new Date().toISOString();
      await db.prepare("update event_responses set approved=1, status='joining', updated_at=? where event_id=? and user_id=?").bind(now,eventId,targetUserId).run();
      const responseRow=await db.prepare("SELECT name FROM event_responses WHERE event_id=? AND user_id=?").bind(eventId,targetUserId).first<{name:string}>();
      const recipientName=name||responseRow?.name||"";
      const eventName=String(eventData.name||"Etkinlik");
      await saveEventNotice(db,access.clubId,{id:`event:${access.clubId}:${eventId}:approval:${targetUserId}`,title:"Katılımınız onaylandı",message:`${eventName} yürüyüşüne katılımınız onaylanmıştır. Etkinlik ayrıntılarını uygulamadan görebilirsiniz.`,sentAt:now,recipients:1,recipientName,eventId,eventName,kind:"approval"},access.userId,targetUserId);
      const capacity=Math.max(0,Number(eventData.capacity)||0);
      const approved=capacity?await db.prepare("SELECT COUNT(*) AS count FROM event_responses WHERE event_id=? AND status='joining' AND approved=1").bind(eventId).first<{count:number}>():null;
      if(capacity&&Number(approved?.count||0)>=capacity){
        await saveEventNotice(db,access.clubId,{id:`event:${access.clubId}:${eventId}:capacity`,title:"Etkinlik kontenjanı doldu",message:`${eventName} etkinliğimizin ${capacity} kişilik kontenjanı dolmuştur. İlginiz için teşekkür ederiz.`,sentAt:now,recipients:Math.max(0,capacity-1),eventId,eventName,kind:"capacity"},access.userId);
      }
      return Response.json({ok:true,userId:targetUserId});
    }
    const rawEvents=(Array.isArray(body.events)?body.events:[]).filter((event):event is StoredEvent=>Boolean(event)&&typeof event==="object"&&Number.isSafeInteger(Number(event.id))&&Number(event.id)>0&&event.point!=="Kişisel rota"&&event.published===true).slice(0,200);
    const db=await getDb(); const now=new Date().toISOString();
    for(const event of rawEvents){const existing=await db.prepare('SELECT club_id FROM shared_events WHERE id=?').bind(Number(event.id)).first<{club_id:string}>();if(existing&&existing.club_id!==access.clubId)throw new ClubAccessError('Etkinlik numarası başka bir kulüpte kullanılıyor. Etkinliği yenileyip tekrar deneyin.',409)}
    const events:StoredEvent[]=[];
    for(const event of rawEvents){
      const leadUserId=await resolveOrVerifyGuideUserId(db,access.clubId,event.leadGuideUserId,event.leadGuide);
      const sweepUserId=await resolveOrVerifyGuideUserId(db,access.clubId,event.sweepGuideUserId,event.sweepGuide);
      events.push(sanitizeStoredEvent(event,access.clubId,leadUserId,sweepUserId));
    }
    await db.batch(events.map(event=>db.prepare("insert into shared_events (id,club_id,payload_json,updated_at) values (?,?,?,?) on conflict(id) do update set payload_json=excluded.payload_json, updated_at=excluded.updated_at where shared_events.club_id=excluded.club_id").bind(Number(event.id),access.clubId,JSON.stringify(event),now)));
    return Response.json({count:events.length});
  }catch(error){return clubAccessFailure(error)}
}
