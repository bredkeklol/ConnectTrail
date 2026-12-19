import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {getClubDirectory} from "../../club-access-server";
import {guideWalkerIsLive,isAssignedSweepGuide} from "../../live-safety";
import {DEFAULT_LIVE_SETTINGS,normalizeLiveSettings} from "../../live-settings";

type StoredEvent={id:number;clubId?:string;published?:boolean;cancelledAt?:string;completedAt?:string;rawDate?:string;liveStartedAt?:string;leadGuide?:string;leadGuideUserId?:string;sweepGuide?:string;sweepGuideUserId?:string};
type WalkerRow={event_id:number;user_id:string;name:string;latitude:number;longitude:number;avatar_key:string|null;updated_at:number};
type SafetyAlertRow={id:string;user_id:string;name:string;kind:"sos"|"off-route";latitude:number;longitude:number;distance_m:number|null;created_at:number};
let safetyAlertsSchemaReady:Promise<void>|null=null;
let liveRouteTracksSchemaReady:Promise<void>|null=null;
let liveSettingsSchemaReady:Promise<void>|null=null;

async function ensureSafetyAlertsTable(db:D1Database){
  if(!safetyAlertsSchemaReady)safetyAlertsSchemaReady=(async()=>{
    await db.prepare("CREATE TABLE IF NOT EXISTS live_safety_alerts (id TEXT PRIMARY KEY, event_id INTEGER NOT NULL, club_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('sos','off-route')), latitude REAL NOT NULL, longitude REAL NOT NULL, distance_m INTEGER, created_at INTEGER NOT NULL)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS live_safety_alerts_event_created ON live_safety_alerts(event_id,created_at)").run();
  })().catch(error=>{safetyAlertsSchemaReady=null;throw error});
  await safetyAlertsSchemaReady;
}

async function ensureLiveRouteTracksTable(db:D1Database){
  if(!liveRouteTracksSchemaReady)liveRouteTracksSchemaReady=db.prepare("CREATE TABLE IF NOT EXISTS live_route_tracks (event_id INTEGER PRIMARY KEY, club_id TEXT NOT NULL, started_at INTEGER NOT NULL, points_json TEXT NOT NULL, updated_at INTEGER NOT NULL)").run().then(()=>{}).catch(error=>{liveRouteTracksSchemaReady=null;throw error});
  await liveRouteTracksSchemaReady;
}

async function ensureLiveSettingsTable(db:D1Database){
  if(!liveSettingsSchemaReady)liveSettingsSchemaReady=db.prepare("CREATE TABLE IF NOT EXISTS live_event_settings (event_id INTEGER PRIMARY KEY, club_id TEXT NOT NULL, off_route_limit_m INTEGER NOT NULL DEFAULT 40, data_send_interval_s INTEGER NOT NULL DEFAULT 40, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)").run().then(()=>{}).catch(error=>{liveSettingsSchemaReady=null;throw error});
  await liveSettingsSchemaReady;
}

async function context(request:Request,eventId:number){
  const identity=await getIdentity(request);
  await getClubDirectory(request);
  if(!Number.isSafeInteger(eventId)||eventId<=0)throw new IdentityError("Geçersiz etkinlik.",400);
  const {env}=await import("cloudflare:workers");
  if(!env.DB||!env.BUCKET)throw new Error("Live walker storage is unavailable");
  const row=await env.DB.prepare("select club_id,payload_json from shared_events where id=?").bind(eventId).first() as {club_id:string;payload_json:string}|null;
  const event=row?JSON.parse(row.payload_json) as StoredEvent:null;
  if(!event?.published||event.cancelledAt||event.completedAt)throw new IdentityError("Etkinlik yayında değil.",404);
  const membership=await env.DB.prepare("select role from club_memberships where club_id=? and (user_id=? or email=?) and status='active'").bind(row?.club_id,identity.id,identity.email).first() as {role:string}|null;
  const ownGuide=await env.DB.prepare("select payload_json from club_records_clean_v535 where club_id=? and kind='guide' and target_user_id=? limit 1").bind(row?.club_id,identity.id).first() as {payload_json:string}|null;
  let legacyAssignedLead=false;
  if(ownGuide&&event?.leadGuide)try{legacyAssignedLead=String((JSON.parse(ownGuide.payload_json) as {name?:string}).name||"").trim().toLocaleLowerCase("tr-TR")===String(event.leadGuide).trim().toLocaleLowerCase("tr-TR")}catch{}
  const assignedLead=Boolean(event?.leadGuideUserId===identity.id||legacyAssignedLead);
  let ownGuideName="";
  if(ownGuide)try{ownGuideName=String((JSON.parse(ownGuide.payload_json) as {name?:string}).name||"").trim()}catch{}
  const assignedSweep=isAssignedSweepGuide(event?.sweepGuideUserId,String(event?.sweepGuide||""),identity.id,ownGuideName);
  const response=await env.DB.prepare("select status,approved from event_responses where event_id=? and user_id=?").bind(eventId,identity.id).first() as {status:string;approved:number}|null;
  const manager=membership?.role==='owner'||membership?.role==='assistant'||assignedLead;
  if(!manager&&!assignedSweep&&!(response?.status==="joining"&&response.approved))throw new IdentityError("Bu yürüyüşün canlı konumlarına erişim izniniz yok.",403);
  await ensureLiveSettingsTable(env.DB);
  const savedSettings=await env.DB.prepare("select data_send_interval_s from live_event_settings where event_id=? and club_id=?").bind(eventId,row!.club_id).first<{data_send_interval_s:number}>();
  const interval=normalizeLiveSettings(savedSettings?{dataSendInterval:savedSettings.data_send_interval_s}:DEFAULT_LIVE_SETTINGS).dataSendInterval;
  const guideLiveCutoff=Date.now()-Math.max(45_000,interval*1000+30_000);
  const guideRows=await env.DB.prepare("select user_id,name,updated_at from live_walkers where event_id=? and updated_at>=?").bind(eventId,guideLiveCutoff).all() as {results?:Array<{user_id:string;name:string;updated_at:number}>};
  const guideLive=guideWalkerIsLive((guideRows.results||[]).map(walker=>({userId:walker.user_id,name:walker.name,updatedAt:walker.updated_at})),event.leadGuideUserId,String(event.leadGuide||""),Date.now(),Math.max(45_000,interval*1000+30_000));
  return {identity,db:env.DB,bucket:env.BUCKET,event,clubId:row!.club_id,manager,assignedLead,assignedSweep,guideLive};
}

export async function GET(request:Request){
  try{
    const url=new URL(request.url);const eventId=Number(url.searchParams.get("eventId"));
    const {identity,db,bucket,manager,clubId,assignedSweep}=await context(request,eventId);
    const cutoff=Date.now()-120_000;
    const avatarUserId=url.searchParams.get("avatar");
    if(avatarUserId){
      const walker=await db.prepare("select avatar_key from live_walkers where event_id=? and user_id=? and updated_at>=?").bind(eventId,avatarUserId,cutoff).first() as {avatar_key:string|null}|null;
      if(!walker?.avatar_key)return new Response(null,{status:404});
      const object=await bucket.get(walker.avatar_key);
      if(!object)return new Response(null,{status:404});
      return new Response(object.body,{headers:{"content-type":"image/jpeg","cache-control":"private, max-age=15"}});
    }
    if(url.searchParams.get("track")==="1"){
      await ensureLiveRouteTracksTable(db);
      const club=await db.prepare("select club_id from shared_events where id=?").bind(eventId).first() as {club_id:string}|null;
      if(!club)throw new IdentityError("Etkinlik bulunamadı.",404);
      const track=await db.prepare("select started_at,points_json,updated_at from live_route_tracks where event_id=? and club_id=?").bind(eventId,club.club_id).first() as {started_at:number;points_json:string;updated_at:number}|null;
      if(!track){
        const eventRow=await db.prepare("select payload_json from shared_events where id=? and club_id=?").bind(eventId,clubId).first<{payload_json:string}>();
        let points:unknown[]=[];
        try{const planned=JSON.parse(eventRow?.payload_json||"{}").routePoints;if(Array.isArray(planned))points=planned}catch{}
        return Response.json({eventId,startedAt:0,updatedAt:0,points,source:"planned"},{headers:{"cache-control":"no-store"}});
      }
      let points:unknown[]=[];try{const parsed=JSON.parse(track.points_json);if(Array.isArray(parsed))points=parsed}catch{}
      return Response.json({eventId,startedAt:track.started_at,updatedAt:track.updated_at,points},{headers:{"cache-control":"no-store"}});
    }
    if(url.searchParams.get("settings")==="1"){
      await ensureLiveSettingsTable(db);
      const saved=await db.prepare("select off_route_limit_m,data_send_interval_s,updated_at from live_event_settings where event_id=? and club_id=?").bind(eventId,clubId).first<{off_route_limit_m:number;data_send_interval_s:number;updated_at:number}>();
      const settings=normalizeLiveSettings(saved?{offRouteLimit:saved.off_route_limit_m,dataSendInterval:saved.data_send_interval_s}:DEFAULT_LIVE_SETTINGS);
      return Response.json({...settings,updatedAt:saved?.updated_at||0},{headers:{"cache-control":"no-store"}});
    }
      if(url.searchParams.get("alerts")==="1"){
        if(!manager&&!assignedSweep)throw new IdentityError("Güvenlik uyarılarını yalnızca kulüp yöneticisi, ana rehber ve artçı rehber görüntüleyebilir.",403);
      await ensureSafetyAlertsTable(db);
      const result=await db.prepare("select id,user_id,name,kind,latitude,longitude,distance_m,created_at from live_safety_alerts where event_id=? and created_at>=? order by created_at desc limit 100").bind(eventId,Date.now()-30*60_000).all() as {results:SafetyAlertRow[]};
      return Response.json((result.results||[]).map(row=>({id:row.id,userId:row.user_id,name:row.name,kind:row.kind,lat:row.latitude,lon:row.longitude,distanceM:row.distance_m,createdAt:row.created_at})),{headers:{"cache-control":"no-store"}});
    }
    const result=await db.prepare("select event_id,user_id,name,latitude,longitude,avatar_key,updated_at from live_walkers where event_id=? and updated_at>=? order by updated_at desc").bind(eventId,cutoff).all() as {results:WalkerRow[]};
    return Response.json((result.results||[]).map((row:WalkerRow)=>({userId:row.user_id,name:row.name,lat:row.latitude,lon:row.longitude,hasAvatar:Boolean(row.avatar_key),updatedAt:row.updated_at,self:row.user_id===identity.id})),{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const body=await request.json() as {action?:"sos"|"off-route"|"settings";eventId?:number;name?:string;lat?:number;lon?:number;distanceM?:number;offRouteLimit?:number;dataSendInterval?:number;photo?:string|null;routePoints?:Array<{lat?:number;lon?:number;ele?:number;breakBefore?:boolean}>;trackStartedAt?:number};
    const eventId=Number(body.eventId);const {identity,db,bucket,clubId,guideLive,assignedLead,event}=await context(request,eventId);
    if(body.action==="settings"){
      if(!assignedLead)throw new IdentityError("Canlı ayarları yalnızca atanmış ana rehber değiştirebilir.",403);
      const settings=normalizeLiveSettings({offRouteLimit:body.offRouteLimit,dataSendInterval:body.dataSendInterval});
      if(settings.offRouteLimit!==body.offRouteLimit||settings.dataSendInterval!==body.dataSendInterval)throw new IdentityError("Canlı güvenlik ayarları geçersiz.",400);
      await ensureLiveSettingsTable(db);
      const now=Date.now();
      await db.prepare("insert into live_event_settings (event_id,club_id,off_route_limit_m,data_send_interval_s,updated_by,updated_at) values (?,?,?,?,?,?) on conflict(event_id) do update set off_route_limit_m=excluded.off_route_limit_m,data_send_interval_s=excluded.data_send_interval_s,updated_by=excluded.updated_by,updated_at=excluded.updated_at where live_event_settings.club_id=excluded.club_id").bind(eventId,clubId,settings.offRouteLimit,settings.dataSendInterval,identity.id,now).run();
      return Response.json({ok:true,...settings,updatedAt:now},{headers:{"cache-control":"no-store"}});
    }
    const lat=Number(body.lat),lon=Number(body.lon);
    if(!Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lon)||Math.abs(lon)>180)throw new IdentityError("Konum geçersiz.",400);
    const name=String(body.name||identity.email.split("@")[0]).trim().slice(0,120)||identity.email;
    if(body.action==="sos"||body.action==="off-route"){
      const distanceM=body.action==="off-route"?Number(body.distanceM):null;
      if(body.action==="off-route"&&(distanceM===null||!Number.isFinite(distanceM)||distanceM<1||distanceM>10000))throw new IdentityError("Rota sapma mesafesi geçersiz.",400);
      if(!guideLive)throw new IdentityError("Canlı yürüyüş başlamadığı için güvenlik uyarısı gönderilemedi.",409);
      if(body.action==="off-route"){
        await ensureLiveSettingsTable(db);
        const saved=await db.prepare("select off_route_limit_m from live_event_settings where event_id=? and club_id=?").bind(eventId,clubId).first<{off_route_limit_m:number}>();
        const limit=normalizeLiveSettings(saved?{offRouteLimit:saved.off_route_limit_m}:DEFAULT_LIVE_SETTINGS).offRouteLimit;
        if(distanceM===null||distanceM<=limit)throw new IdentityError("Bildirilen sapma, rehberin belirlediği sınırın altında.",409);
      }
      await ensureSafetyAlertsTable(db);
      const now=Date.now();
      if(body.action==="off-route"){
        const recent=await db.prepare("select id from live_safety_alerts where event_id=? and user_id=? and kind='off-route' and created_at>? limit 1").bind(eventId,identity.id,now-60_000).first<{id:string}>();
        if(recent)return Response.json({ok:true,duplicate:true},{headers:{"cache-control":"no-store"}});
      }else{
        const recent=await db.prepare("select id from live_safety_alerts where event_id=? and user_id=? and kind='sos' and created_at>? limit 1").bind(eventId,identity.id,now-15_000).first<{id:string}>();
        if(recent)return Response.json({ok:true,duplicate:true},{headers:{"cache-control":"no-store"}});
      }
      const alertId=crypto.randomUUID();
      await db.prepare("insert into live_safety_alerts (id,event_id,club_id,user_id,name,kind,latitude,longitude,distance_m,created_at) values (?,?,?,?,?,?,?,?,?,?)").bind(alertId,eventId,clubId,identity.id,name,body.action,lat,lon,distanceM,now).run();
      return Response.json({ok:true,alertId,createdAt:now},{headers:{"cache-control":"no-store"}});
    }
    if(body.routePoints){
      if(!assignedLead)throw new IdentityError("Canlı rota çizgisini yalnızca atanmış ana rehber paylaşabilir.",403);
      const points=body.routePoints.filter(point=>point&&Number.isFinite(point.lat)&&Math.abs(Number(point.lat))<=90&&Number.isFinite(point.lon)&&Math.abs(Number(point.lon))<=180).slice(0,4000).map(point=>({lat:Number(point.lat),lon:Number(point.lon),...(Number.isFinite(point.ele)?{ele:Number(point.ele)}:{}),...(point.breakBefore?{breakBefore:true}:{})}));
      if(!points.length)throw new IdentityError("Canlı rota noktaları bulunamadı.",400);
      const pointsJson=JSON.stringify(points);
      if(pointsJson.length>500_000)throw new IdentityError("Canlı rota verisi çok büyük.",413);
      await ensureLiveRouteTracksTable(db);
      const now=Date.now();
      const startedAt=Number.isFinite(body.trackStartedAt)?Math.min(now,Math.max(0,Math.round(Number(body.trackStartedAt)))):Date.parse(String(event.liveStartedAt||""))||now;
      await db.prepare("insert into live_route_tracks (event_id,club_id,started_at,points_json,updated_at) values (?,?,?,?,?) on conflict(event_id) do update set started_at=excluded.started_at,points_json=excluded.points_json,updated_at=excluded.updated_at where live_route_tracks.club_id=excluded.club_id").bind(eventId,clubId,startedAt,pointsJson,now).run();
    }
    const existing=await db.prepare("select avatar_key from live_walkers where event_id=? and user_id=?").bind(eventId,identity.id).first() as {avatar_key:string|null}|null;
    let avatarKey=existing?.avatar_key||null;
    if(Object.hasOwn(body,"photo")){
      if(body.photo){
        const match=/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(body.photo);
        if(!match)throw new IdentityError("Profil fotoğrafı geçersiz.",400);
        const bytes=Uint8Array.from(atob(match[1]),character=>character.charCodeAt(0));
        if(bytes.byteLength>48_000)throw new IdentityError("Profil fotoğrafı çok büyük.",400);
        avatarKey=`live-avatars/${identity.id}.jpg`;
        await bucket.put(avatarKey,bytes,{httpMetadata:{contentType:"image/jpeg"}});
      }else if(avatarKey){await bucket.delete(avatarKey);avatarKey=null}
    }
    await db.prepare("insert into live_walkers (event_id,user_id,name,latitude,longitude,avatar_key,updated_at) values (?,?,?,?,?,?,?) on conflict(event_id,user_id) do update set name=excluded.name,latitude=excluded.latitude,longitude=excluded.longitude,avatar_key=excluded.avatar_key,updated_at=excluded.updated_at").bind(eventId,identity.id,name,lat,lon,avatarKey,Date.now()).run();
    return Response.json({ok:true},{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}

export async function DELETE(request:Request){
  try{
    const url=new URL(request.url);
    const eventId=Number(url.searchParams.get("eventId"));
    const alertId=url.searchParams.get("alertId");
    const {identity,db,bucket,clubId,manager,assignedSweep}=await context(request,eventId);
    if(alertId){
      if(!manager&&!assignedSweep)throw new IdentityError("Güvenlik uyarılarını yalnızca kulüp yöneticisi, ana rehber ve artçı rehber onaylayabilir.",403);
      await ensureSafetyAlertsTable(db);
      await db.prepare("delete from live_safety_alerts where id=? and event_id=? and club_id=?").bind(alertId,eventId,clubId).run();
      return Response.json({ok:true,acknowledged:true},{headers:{"cache-control":"no-store"}});
    }
    const walker=await db.prepare("select avatar_key from live_walkers where event_id=? and user_id=?").bind(eventId,identity.id).first() as {avatar_key:string|null}|null;
    await db.prepare("delete from live_walkers where event_id=? and user_id=?").bind(eventId,identity.id).run();
    if(walker?.avatar_key)await bucket.delete(walker.avatar_key);
    return Response.json({ok:true});
  }catch(error){return identityFailure(error)}
}
