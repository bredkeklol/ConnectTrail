import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {canAccessEvent,visibleEventCondition} from "../../event-access";
import {sniffImageType} from "../../club-data-security";
import {allowRequestShared} from "../../rate-limit";

type RoutePhotoRow={id:string;user_id:string;club_id:string|null;event_id:number|null;route_name:string;owner_id:string|null;owner_name:string|null;owner_role:string|null;guide_name:string|null;r2_key:string;captured_at:string;latitude:number;longitude:number;accuracy:number;altitude:number|null;x:number;y:number;created_at:string};
const noStore={"cache-control":"no-store"};
const allowedTypes:Record<string,true>={"image/jpeg":true,"image/png":true,"image/webp":true};
async function runtime(){const {env}=await import("cloudflare:workers");return env as unknown as {DB?:D1Database;BUCKET?:R2Bucket}}

function serializePhoto(row:RoutePhotoRow){
  return {
    id:row.id,
    key:row.r2_key,
    dataUrl:`/api/route-photos?key=${encodeURIComponent(row.r2_key)}`,
    routeName:row.route_name,
    eventId:row.event_id??undefined,
    capturedAt:row.captured_at,
    latitude:row.latitude,
    longitude:row.longitude,
    accuracy:row.accuracy,
    altitude:row.altitude,
    guideName:row.guide_name||row.owner_name||"",
    ownerId:row.owner_id||undefined,
    ownerName:row.owner_name||undefined,
    ownerRole:row.owner_role||undefined,
    syncStatus:"synced",
    x:row.x,
    y:row.y,
  };
}

export async function GET(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new IdentityError("Rota fotoğraflarına şu anda ulaşılamıyor.",503);
    const url=new URL(request.url);const key=url.searchParams.get("key")?.trim();
    if(key){
      const row=await env.DB.prepare("SELECT * FROM route_photos WHERE r2_key=?").bind(key).first<RoutePhotoRow>();
      if(!row)return new Response("Bulunamadı",{status:404});
      let allowed=row.user_id===identity.id;
      if(!allowed&&row.event_id&&row.event_id>0)allowed=await canAccessEvent(env.DB,row.event_id,{id:identity.id,email:identity.email});
      if(!allowed)return new Response("Bulunamadı",{status:404});
      if(!env.BUCKET)throw new IdentityError("Fotoğraf alanına şu anda ulaşılamıyor.",503);
      const object=await env.BUCKET.get(key);if(!object)return new Response("Bulunamadı",{status:404});
      const headers=new Headers();object.writeHttpMetadata(headers);headers.set("cache-control","private, no-store");headers.set("x-content-type-options","nosniff");
      return new Response(object.body,{headers});
    }
    const condition=visibleEventCondition("e",{id:identity.id,email:identity.email});
    const rows=await env.DB.prepare(`SELECT rp.* FROM route_photos rp LEFT JOIN shared_events e ON e.id=rp.event_id
      WHERE rp.user_id=? OR (rp.event_id IS NOT NULL AND e.id IS NOT NULL AND ${condition.sql})
      ORDER BY rp.captured_at`).bind(identity.id,...condition.params).all<RoutePhotoRow>();
    return Response.json({photos:(rows.results||[]).map(serializePhoto)},{headers:noStore});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB||!env.BUCKET)throw new IdentityError("Rota fotoğrafı deposuna şu anda ulaşılamıyor.",503);
    if(!(await allowRequestShared(env.DB,`route-photos-write:${identity.id}`,30,60_000)))throw new IdentityError("Çok fazla fotoğraf yükleme isteği yapıldı. Lütfen kısa süre sonra deneyin.",429);
    const length=Number(request.headers.get("content-length")||0);if(length>12*1024*1024)throw new IdentityError("Fotoğraf isteği boyut sınırını aşıyor.",413);
    const form=await request.formData();const file=form.get("file");const rawMeta=String(form.get("metadata")||"");
    if(!(file instanceof File)||!allowedTypes[file.type]||file.size>8*1024*1024)throw new IdentityError("Geçersiz fotoğraf.",415);
    const photoBytes=new Uint8Array(await file.arrayBuffer());
    const detectedType=sniffImageType(photoBytes);
    if(!detectedType||!allowedTypes[detectedType])throw new IdentityError("Geçersiz fotoğraf.",415);
    let meta:Record<string,unknown>={};try{const parsed=JSON.parse(rawMeta);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))meta=parsed as Record<string,unknown>}catch{throw new IdentityError("Fotoğraf bilgileri geçersiz.",400)}
    const routeName=String(meta.routeName||"").trim().slice(0,200);
    const rawEventId=Math.trunc(Number(meta.eventId));const eventId=Number.isFinite(rawEventId)&&rawEventId!==0?rawEventId:null;
    const latitude=Number(meta.latitude),longitude=Number(meta.longitude),accuracy=Math.trunc(Number(meta.accuracy)||0),x=Number.isFinite(Number(meta.x))?Number(meta.x):50,y=Number.isFinite(Number(meta.y))?Number(meta.y):50;
    const altitude=meta.altitude===null||meta.altitude===undefined||meta.altitude===""?null:Math.trunc(Number(meta.altitude));
    if(!routeName||!Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180)throw new IdentityError("Fotoğraf konum bilgileri geçersiz.",400);
    if(altitude!==null&&!Number.isFinite(altitude))throw new IdentityError("Fotoğraf yükseklik bilgisi geçersiz.",400);
    const existing=await env.DB.prepare("SELECT COUNT(*) AS count FROM route_photos WHERE user_id=? AND route_name=?").bind(identity.id,routeName).first<{count:number}>();
    if(Number(existing?.count||0)>=5)throw new IdentityError("Bu parkurda her kullanıcı en fazla 5 koordinatlı fotoğraf kaydedebilir.",409);
    let clubId=request.headers.get("x-connecttrail-club-id")?.trim()||null;
    if(eventId&&eventId>0){if(!(await canAccessEvent(env.DB,eventId,{id:identity.id,email:identity.email})))throw new IdentityError("Bu etkinliğe fotoğraf ekleme yetkiniz yok.",403);const event=await env.DB.prepare("SELECT club_id FROM shared_events WHERE id=?").bind(eventId).first<{club_id:string}>();if(event?.club_id)clubId=event.club_id}
    const id=crypto.randomUUID();const r2Key=`route-photos/${identity.id}/${id}.jpg`;const now=new Date().toISOString();
    const capturedAt=typeof meta.capturedAt==="string"&&meta.capturedAt.trim()?meta.capturedAt.trim().slice(0,40):now;
    await env.BUCKET.put(r2Key,photoBytes,{httpMetadata:{contentType:detectedType,cacheControl:"private, no-store"},customMetadata:{userId:identity.id,eventId:eventId?String(eventId):""}});
    const row:RoutePhotoRow={id,user_id:identity.id,club_id:clubId,event_id:eventId,route_name:routeName,owner_id:String(meta.ownerId||"").slice(0,160)||null,owner_name:String(meta.ownerName||"").slice(0,120)||null,owner_role:String(meta.ownerRole||"").slice(0,40)||null,guide_name:String(meta.guideName||"").slice(0,120)||null,r2_key:r2Key,captured_at:capturedAt,latitude,longitude,accuracy,altitude,x,y,created_at:now};
    try{
      await env.DB.prepare("INSERT INTO route_photos (id,user_id,club_id,event_id,route_name,owner_id,owner_name,owner_role,guide_name,r2_key,captured_at,latitude,longitude,accuracy,altitude,x,y,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id,identity.id,clubId,eventId,routeName,row.owner_id,row.owner_name,row.owner_role,row.guide_name,r2Key,capturedAt,latitude,longitude,accuracy,altitude,x,y,now).run();
    }catch(error){await env.BUCKET.delete(r2Key).catch(()=>{});throw error}
    return Response.json({ok:true,photo:serializePhoto(row)},{headers:noStore});
  }catch(error){return identityFailure(error)}
}

export async function DELETE(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB||!env.BUCKET)throw new IdentityError("Rota fotoğrafı deposuna şu anda ulaşılamıyor.",503);
    const body=await request.json() as {key?:string;id?:string};const key=String(body.key||"").trim(),id=String(body.id||"").trim();
    if(!key&&!id)throw new IdentityError("Fotoğraf bilgisi gerekli.",400);
    const row=key?await env.DB.prepare("SELECT * FROM route_photos WHERE r2_key=?").bind(key).first<RoutePhotoRow>():await env.DB.prepare("SELECT * FROM route_photos WHERE id=?").bind(id).first<RoutePhotoRow>();
    if(!row)throw new IdentityError("Fotoğraf bulunamadı.",404);
    let allowed=row.user_id===identity.id;
    if(!allowed&&row.club_id){const member=await env.DB.prepare("SELECT role FROM club_memberships WHERE club_id=? AND status='active' AND role IN ('owner','assistant') AND (user_id=? OR lower(email)=?) LIMIT 1").bind(row.club_id,identity.id,identity.email).first<{role:string}>();if(member)allowed=true}
    if(!allowed&&row.event_id&&row.event_id>0){const event=await env.DB.prepare("SELECT payload_json FROM shared_events WHERE id=?").bind(row.event_id).first<{payload_json:string}>();if(event){try{const payload=JSON.parse(event.payload_json) as {leadGuideUserId?:string;sweepGuideUserId?:string};if(payload.leadGuideUserId===identity.id||payload.sweepGuideUserId===identity.id)allowed=true}catch{/* Bozuk etkinlik kaydı yetki vermez. */}}}
    if(!allowed)throw new IdentityError("Bu fotoğrafı silme yetkiniz yok.",403);
    await env.BUCKET.delete(row.r2_key).catch(()=>{});
    await env.DB.prepare("DELETE FROM route_photos WHERE id=?").bind(row.id).run();
    return Response.json({ok:true},{headers:noStore});
  }catch(error){return identityFailure(error)}
}
