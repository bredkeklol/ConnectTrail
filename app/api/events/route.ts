import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {getClubAccess,clubAccessFailure,ClubAccessError} from "../../club-access-server";
import {archivePastEvent,istanbulToday} from "../../past-event-archive";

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

async function eventPermissions(db:D1Database,clubId:string,event:StaffEvent,identity:{id:string;email:string}){
  const membership=await db.prepare("select role from club_memberships where club_id=? and (user_id=? or lower(email)=?) and status='active'").bind(clubId,identity.id,identity.email.trim().toLowerCase()).first<{role:string}>();
  const manager=membership?.role==="owner"||membership?.role==="assistant";
  let assignedLead=Boolean(event.leadGuideUserId&&String(event.leadGuideUserId)===identity.id);
  if(!assignedLead&&event.leadGuide){
    const guide=await db.prepare("select payload_json from club_records_clean_v535 where club_id=? and kind='guide' and target_user_id=? limit 1").bind(clubId,identity.id).first<{payload_json:string}>();
    if(guide){
      let guidePayload:unknown=null;
      try{guidePayload=JSON.parse(guide.payload_json)}catch{}
      if(guidePayload&&typeof guidePayload==="object"&&"name" in guidePayload){
        const guideName=String(guidePayload.name||"").trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR");
        const eventLeadName=String(event.leadGuide||"").trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR");
        assignedLead=guideName===eventLeadName;
      }
    }
  }
  return {manager,assignedLead};
}

export async function GET(request:Request){
  try{
    const identity=await getIdentity(request);
    const db=await getDb();
    const scope=new URL(request.url).searchParams.get("scope");
    if(scope==="mine"){
      const result=await db.prepare("select event_id as eventId,name,status,approved from event_responses where user_id=? order by updated_at desc").bind(identity.id).all();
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
    const result=await db.prepare("select id,club_id,payload_json from shared_events order by updated_at desc").all<{id:number;club_id:string;payload_json:string}>();
    const today=istanbulToday(new Date());const now=new Date().toISOString();
    const events=[] as ReturnType<typeof publicEvent>[];
    for(const row of result.results||[]){
      if(!Number.isSafeInteger(row.id)||row.id<=0)continue;
      let original:StoredEvent;
      try{original=JSON.parse(row.payload_json) as StoredEvent}catch{continue}
      const event=archivePastEvent(original,today,now);
      if(event!==original)await db.prepare("update shared_events set payload_json=?,updated_at=? where id=? and club_id=? and payload_json=?").bind(JSON.stringify(event),now,row.id,row.club_id,row.payload_json).run();
      events.push(publicEvent(event,row.club_id));
    }
    return Response.json(events,{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const body=await request.json() as {events?:unknown;event?:unknown;action?:unknown;eventId?:unknown;status?:unknown;name?:unknown;userId?:unknown;reason?:unknown};
    if(body.action==="response"){
      const identity=await getIdentity(request);
      const eventId=Number(body.eventId);
      const status=body.status;
      if(!Number.isSafeInteger(eventId)||!['joining','thinking','not-joining'].includes(String(status)))throw new IdentityError("Geçersiz katılım yanıtı.",400);
      const db=await getDb();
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
      const liveEvent={...event,liveStartedAt:now};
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
      const published={...event,id:eventId,clubId:access.clubId,published:true};
      const publishedAt=String(event.publishedAt||new Date().toISOString());
      await db.prepare("INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at WHERE shared_events.club_id=excluded.club_id").bind(eventId,access.clubId,JSON.stringify(published),publishedAt).run();
      const saved=await db.prepare("SELECT club_id,payload_json FROM shared_events WHERE id=?").bind(eventId).first<{club_id:string;payload_json:string}>();
      if(!saved||saved.club_id!==access.clubId||(JSON.parse(saved.payload_json) as StoredEvent).published!==true)throw new ClubAccessError("Etkinliğin yayın kaydı doğrulanamadı. Yeniden deneyin.",503);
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
      await db.prepare("update shared_events set payload_json=?, updated_at=? where id=? and club_id=?")
        .bind(JSON.stringify({...event,cancelledAt,cancellationReason:reason,published:false}),cancelledAt,eventId,access.clubId).run();
      return Response.json({ok:true,cancelledAt});
    }
    if(body.action==="approve"){
      const eventId=Number(body.eventId);const userId=String(body.userId||"").trim();const name=String(body.name||"").trim();
      if(!Number.isSafeInteger(eventId)||(!userId&&!name))throw new ClubAccessError("Katılımcı bulunamadı.",400);
      const db=await getDb();
      const event=await db.prepare('SELECT id FROM shared_events WHERE id=? AND club_id=?').bind(eventId,access.clubId).first();if(!event)throw new ClubAccessError('Etkinlik bulunamadı.',404);
      let targetUserId=userId;
      if(!targetUserId){
        const matches=await db.prepare("select user_id from event_responses where event_id=? and name=?").bind(eventId,name).all<{user_id:string}>();
        const rows=matches.results||[];
        if(rows.length!==1)throw new ClubAccessError(rows.length?"Aynı isimde birden fazla katılımcı var. Kullanıcı kimliği gerekli.":"Katılımcı bulunamadı.",rows.length?409:404);
        targetUserId=rows[0].user_id;
      }
      const now=new Date().toISOString();
      await db.prepare("update event_responses set approved=1, status='joining', updated_at=? where event_id=? and user_id=?").bind(now,eventId,targetUserId).run();
      return Response.json({ok:true,userId:targetUserId});
    }
    const events=(Array.isArray(body.events)?body.events:[]).filter((event):event is StoredEvent=>Boolean(event)&&typeof event==="object"&&Number.isSafeInteger(Number(event.id))&&Number(event.id)>0&&event.point!=="Kişisel rota"&&event.published===true).slice(0,200);
    const db=await getDb(); const now=new Date().toISOString();
    for(const event of events){const existing=await db.prepare('SELECT club_id FROM shared_events WHERE id=?').bind(Number(event.id)).first<{club_id:string}>();if(existing&&existing.club_id!==access.clubId)throw new ClubAccessError('Etkinlik numarası başka bir kulüpte kullanılıyor. Etkinliği yenileyip tekrar deneyin.',409)}
    await db.batch(events.map(event=>db.prepare("insert into shared_events (id,club_id,payload_json,updated_at) values (?,?,?,?) on conflict(id) do update set payload_json=excluded.payload_json, updated_at=excluded.updated_at where shared_events.club_id=excluded.club_id").bind(Number(event.id),access.clubId,JSON.stringify(event),now)));
    return Response.json({count:events.length});
  }catch(error){return clubAccessFailure(error)}
}
