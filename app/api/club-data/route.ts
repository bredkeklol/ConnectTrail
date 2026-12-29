import {getClubAccess,clubAccessFailure,ClubAccessError} from "../../club-access-server";
import {decryptClubIdentity,encryptClubIdentity,maskIdentity,parseProfilePhoto} from "../../club-data-security";
import {allowRequestShared} from "../../rate-limit";

type ClubRecord={id:string;kind:string;payload_json:string;target_user_id:string|null;target_phone:string|null;created_at:string;updated_at:string};
type RecordPayload={id?:string|number;[key:string]:unknown};
const normalizePhone=(value:string)=>value.replace(/\D/g,"");
async function getRuntime(){const {env}=await import("cloudflare:workers");return env as unknown as {DB?:D1Database;BUCKET?:R2Bucket;CLUB_DATA_ENCRYPTION_KEY?:string}}
async function getEncryptionSecret(){const env=await getRuntime();if(!env.CLUB_DATA_ENCRYPTION_KEY)throw new ClubAccessError("Şifreli profil kaydı yapılandırılmamış.",503);return env.CLUB_DATA_ENCRYPTION_KEY}
const photoUrl=(id:string,clubId:string)=>`/api/club-data?photoFor=${encodeURIComponent(id)}&clubId=${encodeURIComponent(clubId)}`;
const memberPhotoUrl=(id:string,clubId:string)=>`/api/member-profile/photo?photoFor=${encodeURIComponent(id)}&clubId=${encodeURIComponent(clubId)}`;
const guideId=(clubId:string,digits:string)=>`guide:${clubId}:${digits}`;
const memberProfileId=(clubId:string,userId:string)=>`member_profile:${clubId}:${userId}`;
async function findGuide(access:Awaited<ReturnType<typeof getClubAccess>>,digits:string){
  const ids=access.clubId==='primary-club-clean-v433'?[guideId(access.clubId,digits),`guide:${digits}`]:[guideId(access.clubId,digits)];
  return access.db.prepare(`SELECT id,payload_json,target_user_id,target_phone FROM club_records_clean_v535 WHERE club_id=? AND kind='guide' AND id IN (${ids.map(()=>'?').join(',')}) LIMIT 1`).bind(access.clubId,...ids).first<{id:string;payload_json:string;target_user_id:string|null;target_phone:string|null}>();
}
async function publicGuide(row:ClubRecord,secret:string,clubId:string,revealIdentity:boolean){
  const guide=JSON.parse(row.payload_json) as RecordPayload;
  const identityCiphertext=String(guide.identityCiphertext||"");
  const photoKey=String(guide.photoKey||"");
  const safe={...guide};delete safe.identityCiphertext;delete safe.photoKey;
  const identity=await decryptClubIdentity(identityCiphertext,secret);
  return {...safe,userId:row.target_user_id||String(safe.userId||"")||undefined,identity:revealIdentity?identity:maskIdentity(identity),identityMasked:Boolean(identity)&&!revealIdentity,photo:photoKey?photoUrl(row.id,clubId):"",profileSynced:Boolean(guide.profileSynced)} as RecordPayload;
}

async function listRecords(access:Awaited<ReturnType<typeof getClubAccess>>){
  const {results=[]}=await access.db.prepare("SELECT id,kind,payload_json,target_user_id,target_phone,created_at,updated_at FROM club_records_clean_v535 WHERE club_id=? ORDER BY updated_at DESC LIMIT 1000").bind(access.clubId).all<ClubRecord>();
  const rows=results||[];
  const isManager=access.role==="owner"||access.role==="assistant";
  const revealIdentity=access.role==="owner";
  const verifiedPhone=normalizePhone(access.phone||"");
  const visible=rows.filter(row=>row.kind==="announcement"&&(!row.target_user_id||row.target_user_id===access.userId)||isManager&&row.kind!=="announcement"||row.kind==="invitation"&&(row.target_user_id===access.userId||Boolean(verifiedPhone&&normalizePhone(row.target_phone||"")===verifiedPhone)||String((JSON.parse(row.payload_json) as RecordPayload).email||"").trim().toLowerCase()===access.email));
  const decode=(kind:string)=>visible.filter(row=>row.kind===kind).flatMap(row=>{try{return[JSON.parse(row.payload_json) as RecordPayload]}catch{return[]}});
  const secret=isManager&&rows.some(row=>row.kind==="guide")?await getEncryptionSecret():"";
  const guides=isManager?await Promise.all(rows.filter(row=>row.kind==="guide").map(row=>publicGuide(row,secret,access.clubId,revealIdentity))):[];
  let members:Array<RecordPayload & {name:string;phone:string;email:string;pending:boolean;invitationStatus:"accepted";clubMemberOnly:boolean;guideEligible:boolean;userId?:string}>=[];
  if(isManager){
    const memberRows=await access.db.prepare(`SELECT m.user_id AS userId,m.email,r.payload_json,p.id AS profileId,p.payload_json AS profileJson,
        (SELECT er.name FROM event_responses er JOIN shared_events se ON se.id=er.event_id WHERE se.club_id=m.club_id AND er.user_id=m.user_id ORDER BY er.updated_at DESC LIMIT 1) AS responseName
      FROM club_memberships m
      LEFT JOIN club_records_clean_v535 r ON r.club_id=m.club_id AND r.target_user_id=m.user_id AND r.kind='membership_request'
      LEFT JOIN club_records_clean_v535 p ON p.id=(SELECT p2.id FROM club_records_clean_v535 p2 WHERE p2.club_id=m.club_id AND p2.kind='member_profile'
        AND ((m.user_id IS NOT NULL AND p2.target_user_id=m.user_id) OR lower(json_extract(p2.payload_json,'$.email'))=lower(m.email))
        ORDER BY p2.updated_at DESC LIMIT 1)
      WHERE m.club_id=? AND m.role='member' AND m.status='active'
      ORDER BY m.created_at,m.email`).bind(access.clubId).all<{userId:string|null;email:string;payload_json:string|null;profileId:string|null;profileJson:string|null;responseName:string|null}>();
    let profileSecret=secret;
    members=await Promise.all((memberRows.results||[]).map(async row=>{
      let application:RecordPayload={};let profile:RecordPayload={};
      try{if(row.payload_json)application=JSON.parse(row.payload_json) as RecordPayload}catch{}
      try{if(row.profileJson)profile=JSON.parse(row.profileJson) as RecordPayload}catch{}
      const identityCiphertext=String(profile.identityCiphertext||"");
      if(identityCiphertext&&!profileSecret)profileSecret=await getEncryptionSecret();
      const identity=identityCiphertext?await decryptClubIdentity(identityCiphertext,profileSecret):"";
      const photoKey=String(profile.photoKey||"");
      return {name:String(profile.name||application.name||row.responseName||row.email),phone:String(profile.phone||application.phone||""),email:String(profile.email||row.email),countryCode:String(profile.countryCode||""),identity:revealIdentity?identity:maskIdentity(identity),identityMasked:Boolean(identity)&&!revealIdentity,photo:photoKey&&row.profileId?memberPhotoUrl(row.profileId,access.clubId):"",profileSynced:Boolean(row.profileJson),updatedAt:String(profile.updatedAt||""),pending:false,invitationStatus:"accepted" as const,clubMemberOnly:true,guideEligible:false,userId:row.userId||undefined};
    }));
  }
  let memberProfile:RecordPayload|null=null;
  const userGuide=rows.find(row=>row.kind==="guide"&&(row.target_user_id===access.userId||Boolean(verifiedPhone&&normalizePhone(String((JSON.parse(row.payload_json) as RecordPayload).phone||""))===verifiedPhone)));
  const ownProfile=rows.find(row=>row.kind==="member_profile"&&row.target_user_id===access.userId);
  const profileRow=ownProfile||userGuide;
  if(profileRow){const guideProfile=userGuide?JSON.parse(userGuide.payload_json) as RecordPayload:{};const own=ownProfile?JSON.parse(ownProfile.payload_json) as RecordPayload:{};const profile={...guideProfile,...own,photoKey:own.photoKey||guideProfile.photoKey,identityCiphertext:own.identityCiphertext||guideProfile.identityCiphertext};const profileSecret=await getEncryptionSecret();memberProfile={...profile,identity:await decryptClubIdentity(String(profile.identityCiphertext||""),profileSecret),photo:profile.photoKey?(ownProfile?memberPhotoUrl(ownProfile.id,access.clubId):photoUrl(userGuide?.id||profileRow.id,access.clubId)):""};delete memberProfile.identityCiphertext;delete memberProfile.photoKey}
  const parseReview=(row:ClubRecord)=>{try{return[JSON.parse(row.payload_json) as RecordPayload]}catch{return[]}};
  const reviewRows=rows.filter(row=>row.kind==="club_review");
  const ownReviewRows=reviewRows.filter(row=>row.target_user_id===access.userId);
  const reviews=(isManager?reviewRows:ownReviewRows).flatMap(parseReview);
  const myReviewedEvents=ownReviewRows.flatMap(row=>{try{return[String((JSON.parse(row.payload_json) as RecordPayload).event||"")].filter(Boolean)}catch{return[]}});
  return {role:access.role,announcements:decode("announcement"),guides,members,invitations:decode("invitation"),memberProfile,reviews,myReviewedEvents,adminNotifications:isManager?decode("admin_notification"):[]};
}

async function saveRecord(access:Awaited<ReturnType<typeof getClubAccess>>,id:string,kind:string,payload:RecordPayload,targetPhone:string|null=null,targetUserId:string|null=null){
  const now=new Date().toISOString();
  await access.db.prepare("INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,payload_json=excluded.payload_json,target_user_id=excluded.target_user_id,target_phone=excluded.target_phone,updated_at=excluded.updated_at WHERE club_records_clean_v535.club_id=excluded.club_id")
    .bind(id,access.clubId,kind,JSON.stringify(payload),targetUserId,targetPhone,access.userId,now,now).run();
}

export async function GET(request:Request){
  try{
    const url=new URL(request.url);const photoFor=url.searchParams.get("photoFor");let accessRequest=request;
    const photoClubId=url.searchParams.get("clubId")?.trim();
    if(photoFor&&photoClubId&&!request.headers.get("x-connecttrail-club-id")){const headers=new Headers(request.headers);headers.set("x-connecttrail-club-id",photoClubId);accessRequest=new Request(request,{headers})}
    const access=await getClubAccess(accessRequest);
    if(photoFor){
      const found=await access.db.prepare("SELECT id,kind,payload_json,target_user_id FROM club_records_clean_v535 WHERE club_id=? AND id=? AND kind IN ('guide','member_profile')").bind(access.clubId,photoFor).first<{id:string;kind:string;payload_json:string;target_user_id:string|null}>();
      const manager=access.role==="owner"||access.role==="assistant";
      const payload=found?JSON.parse(found.payload_json) as RecordPayload:{};
      const phoneMatch=found?.kind==="guide"&&Boolean(access.phone)&&normalizePhone(String(payload.phone||""))===normalizePhone(access.phone||"");
      if(!found||(!manager&&found.target_user_id!==access.userId&&!phoneMatch))return new Response("Bulunamadı",{status:404});
      const key=String(payload.photoKey||"");if(!key)return new Response("Bulunamadı",{status:404});
      const env=await getRuntime();if(!env.BUCKET)throw new ClubAccessError("Fotoğraf alanına şu anda ulaşılamıyor.",503);
      const object=await env.BUCKET.get(key);if(!object)return new Response("Bulunamadı",{status:404});
      const headers=new Headers();object.writeHttpMetadata(headers);headers.set("cache-control","private, no-store");headers.set("x-content-type-options","nosniff");
      return new Response(object.body,{headers});
    }
    return Response.json(await listRecords(access),{headers:{"cache-control":"no-store"}})
  }
  catch(error){return clubAccessFailure(error)}
}

export async function POST(request:Request){
  try{
    const access=await getClubAccess(request);
    if(!(await allowRequestShared(access.db,`club-data-write:${access.userId}`,120,60_000)))throw new ClubAccessError("Çok fazla kulüp işlemi yapıldı. Lütfen kısa süre sonra deneyin.",429);
    const length=Number(request.headers.get("content-length")||0);if(length>8*1024*1024)throw new ClubAccessError("İstek 8 MB boyut sınırını aşıyor.",413);
    const body=await request.json() as {action?:string;title?:string;message?:string;recipients?:number;name?:string;phone?:string;userId?:string;eventId?:number;clubName?:string;invitationId?:string|number;status?:string;announcements?:Array<Record<string,unknown>>;guides?:Array<Record<string,unknown>>;invitations?:Array<Record<string,unknown>>;countryCode?:string;email?:string;identity?:string;photo?:string;event?:string;organization?:number;guidance?:number;safety?:number;routeMatch?:number;satisfaction?:number;comment?:string};
    const manager=access.role==="owner"||access.role==="assistant";
    const now=new Date().toISOString();

    if(body.action==="review.create"){
      const event=String(body.event||"").trim().slice(0,200);
      const score=(value:unknown)=>{const n=Math.trunc(Number(value));return Number.isFinite(n)&&n>=1&&n<=5?n:null};
      const organization=score(body.organization),guidance=score(body.guidance),safety=score(body.safety),routeMatch=score(body.routeMatch),satisfaction=score(body.satisfaction);
      if(!event||organization===null||guidance===null||safety===null||routeMatch===null||satisfaction===null)throw new ClubAccessError("Değerlendirme bilgileri geçersiz.",400);
      const comment=String(body.comment??"").trim().slice(0,400);
      const reviewCount=await access.db.prepare("SELECT COUNT(*) AS count FROM club_records_clean_v535 WHERE club_id=? AND kind='club_review' AND target_user_id=?").bind(access.clubId,access.userId).first<{count:number}>();
      if(Number(reviewCount?.count||0)>=100)throw new ClubAccessError("En fazla 100 yürüyüş değerlendirmesi kaydedebilirsiniz.",409);
      const id=`club_review:${access.clubId}:${access.userId}:${encodeURIComponent(event.toLocaleLowerCase("tr-TR"))}`;
      const existing=await access.db.prepare("SELECT id FROM club_records_clean_v535 WHERE club_id=? AND id=?").bind(access.clubId,id).first();
      if(existing)throw new ClubAccessError("Bu yürüyüşü daha önce değerlendirdiniz.",409);
      const review={id:Date.now(),event,organization,guidance,safety,routeMatch,satisfaction,comment,createdAt:new Intl.DateTimeFormat("tr-TR",{dateStyle:"long"}).format(new Date())};
      await saveRecord(access,id,"club_review",review,null,access.userId);
      return Response.json({ok:true,review},{headers:{"cache-control":"no-store"}});
    }

    if(body.action==="guide.profile"){
      const name=String(body.name||"").trim().slice(0,120);const countryCode=String(body.countryCode||"TR").trim().slice(0,2).toUpperCase();
      const email=access.email.trim().slice(0,254).toLowerCase();const identity=String(body.identity||"").trim().slice(0,24);const phone=String(body.phone||"").trim().slice(0,40);const phoneDigits=normalizePhone(phone);const verifiedPhone=normalizePhone(access.phone||"");
      if(!name||phoneDigits.length<4||phoneDigits.length>15)throw new ClubAccessError("Ad soyad ve geçerli telefon numarası gerekli.",400);
      if(countryCode==="TR"&&identity&&!/^\d{11}$/.test(identity))throw new ClubAccessError("T.C. kimlik numarası 11 rakam olmalıdır.",400);
      const matched=await access.db.prepare("SELECT id,payload_json,target_user_id,target_phone FROM club_records_clean_v535 WHERE club_id=? AND kind='guide' AND (target_user_id=? OR (?<>'' AND (id=? OR id=?))) LIMIT 1").bind(access.clubId,access.userId,verifiedPhone,guideId(access.clubId,verifiedPhone),`guide:${verifiedPhone}`).first<{id:string;payload_json:string;target_user_id:string|null;target_phone:string|null}>();
      if(!matched&&verifiedPhone&&verifiedPhone!==phoneDigits)throw new ClubAccessError("Profil telefonunuz, davetteki doğrulanmış telefonla eşleşmiyor.",403);
      const profileId=memberProfileId(access.clubId,access.userId);
      const legacyProfileId=`member_profile:${access.userId}`;
      const oldProfile=await access.db.prepare("SELECT payload_json FROM club_records_clean_v535 WHERE club_id=? AND id IN (?,?) AND kind='member_profile' LIMIT 1").bind(access.clubId,profileId,legacyProfileId).first<{payload_json:string}>();
      const previousProfile=oldProfile?JSON.parse(oldProfile.payload_json) as RecordPayload:{};
      const previousGuide=matched?JSON.parse(matched.payload_json) as RecordPayload:{};
      const env=await getRuntime();if(!env.BUCKET)throw new ClubAccessError("Profil fotoğrafı alanına şu anda ulaşılamıyor.",503);
      let photoKey=String(previousProfile.photoKey||previousGuide.photoKey||"");let newPhotoKey="";let removedPhotoKey="";
      if(typeof body.photo==="string"&&body.photo.startsWith("data:")){
        let parsed;try{parsed=parseProfilePhoto(body.photo)}catch(error){throw new ClubAccessError(error instanceof Error?error.message:"Geçerli bir fotoğraf seçin.",400)}
        newPhotoKey=`clean-v535/club-members/${access.userId}/${crypto.randomUUID()}`;
        await env.BUCKET.put(newPhotoKey,parsed.bytes,{httpMetadata:{contentType:parsed.contentType,cacheControl:"private, no-store"},customMetadata:{userId:access.userId}});
        removedPhotoKey=photoKey;photoKey=newPhotoKey;
      }else if(body.photo===""){
        removedPhotoKey=photoKey;photoKey="";
      }else if(typeof body.photo==="string"&&!body.photo.startsWith("/api/club-data?photoFor="))throw new ClubAccessError("Profil fotoğrafı biçimi geçersiz.",400);
      const secret=await getEncryptionSecret();const identityCiphertext=await encryptClubIdentity(identity,secret);
      const memberProfile={name,phone:matched?String(previousGuide.phone||phone):phone,countryCode,email,identityCiphertext,photoKey,updatedAt:now};
      try{
        await saveRecord(access,profileId,"member_profile",memberProfile,null,access.userId);
        if(matched){const guide={...previousGuide,name,identityCiphertext,photoKey,profileSynced:true,updatedAt:now};await saveRecord(access,matched.id,"guide",guide,matched.target_phone,access.userId)}
        if(removedPhotoKey&&removedPhotoKey!==photoKey)await env.BUCKET.delete(removedPhotoKey);
      }catch(error){if(newPhotoKey)await env.BUCKET.delete(newPhotoKey).catch(()=>{});throw error}
      const result={name,phone:memberProfile.phone,countryCode,email,identity,photo:photoKey?photoUrl(matched?.id||profileId,access.clubId):"",updatedAt:now};
      return Response.json({ok:true,linkedToClub:Boolean(matched)||access.role==="member",memberProfile:result},{headers:{"cache-control":"no-store"}});
    }

    if(body.action==="invitation.respond"){
      const id=String(body.invitationId||"");
      const status=body.status;
      if(!id||!(status==="accepted"||status==="rejected"))throw new ClubAccessError("Geçersiz davet yanıtı.",400);
      const found=await access.db.prepare("SELECT id,kind,payload_json,target_user_id,target_phone FROM club_records_clean_v535 WHERE club_id=? AND kind='invitation' AND (id=? OR json_extract(payload_json,'$.id')=?) LIMIT 1").bind(access.clubId,id,id).first<Pick<ClubRecord,"id"|"kind"|"payload_json"|"target_user_id"|"target_phone">>();
      if(!found)throw new ClubAccessError("Davet bulunamadı.",404);
      const invite=JSON.parse(found.payload_json) as RecordPayload;
      const verifiedPhone=normalizePhone(access.phone||"");
      const invitedEmail=String(invite.email||"").trim().toLowerCase();
      if(found.target_user_id!==access.userId&&(!verifiedPhone||normalizePhone(found.target_phone||"")!==verifiedPhone)&&(!invitedEmail||invitedEmail!==access.email))throw new ClubAccessError("Bu davet, doğrulanmış telefon veya e-posta hesabınıza ait değil.",403);
      const next={...invite,status,respondedAt:now};
      await access.db.prepare("UPDATE club_records_clean_v535 SET payload_json=?,target_user_id=?,updated_at=? WHERE club_id=? AND id=?").bind(JSON.stringify(next),access.userId,now,access.clubId,found.id).run();
      const phone=normalizePhone(String(invite.phone||found.target_phone||""));
      if(phone){
        const guide=await findGuide(access,phone);
        if(guide){const value=JSON.parse(guide.payload_json) as RecordPayload;await access.db.prepare("UPDATE club_records_clean_v535 SET payload_json=?,target_user_id=?,updated_at=? WHERE club_id=? AND id=?").bind(JSON.stringify({...value,pending:status!=="accepted",invitationStatus:status}),access.userId,now,access.clubId,guide.id).run()}
      }
      return Response.json({ok:true,invitation:next},{headers:{"cache-control":"no-store"}});
    }

    if(!manager)throw new ClubAccessError("Kulüp kayıtlarını düzenleme yetkiniz yok.",403);
    if(body.action==="legacy.import"){
      const existing=await access.db.prepare("SELECT COUNT(*) AS count FROM club_records_clean_v535 WHERE club_id=?").bind(access.clubId).first<{count:number}>();
      if(Number(existing?.count||0)>0)return Response.json({ok:true,alreadyImported:true},{headers:{"cache-control":"no-store"}});
      const announcements=(Array.isArray(body.announcements)?body.announcements:[]).slice(0,200);
      const guides=(Array.isArray(body.guides)?body.guides:[]).slice(0,200);
      const invitations=(Array.isArray(body.invitations)?body.invitations:[]).slice(0,200);
      const statements=[] as ReturnType<typeof access.db.prepare>[];
      const insert=(id:string,kind:string,payload:RecordPayload,targetPhone:string|null=null)=>{
        const now=new Date().toISOString();
        statements.push(access.db.prepare("INSERT OR IGNORE INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?, ?,?,NULL,?,?,?,?)").bind(id,access.clubId,kind,JSON.stringify(payload),targetPhone,access.userId,now,now));
      };
      for(const [index,item] of announcements.entries()){
        const title=String(item.title||"").trim().slice(0,70),message=String(item.message||"").trim().slice(0,500);
        if(!title||!message||!(["broadcast","announcement"].includes(String(item.kind||"broadcast")))||item.recipientName)continue;
        const legacyId=typeof item.id==="string"||typeof item.id==="number"?item.id:`legacy-${index}`;
        const payload={id:legacyId,title,message,sentAt:String(item.sentAt||now),recipients:Math.max(0,Math.min(10000,Number(item.recipients)||0)),kind:String(item.kind||"broadcast")};
        insert(`announcement:legacy:${access.clubId}:${String(payload.id)}`,"announcement",payload);
      }
      for(const item of guides){
        const name=String(item.name||"").trim().slice(0,120),phone=String(item.phone||"").trim().slice(0,40),digits=normalizePhone(phone);
        if(!name||digits.length<4||digits.length>15)continue;
        insert(guideId(access.clubId,digits),"guide",{name,phone,pending:Boolean(item.pending),invitationStatus:item.invitationStatus==="accepted"||item.invitationStatus==="rejected"?item.invitationStatus:"pending"});
      }
      for(const [index,item] of invitations.entries()){
        const name=String(item.name||"").trim().slice(0,120),phone=String(item.phone||"").trim().slice(0,40),digits=normalizePhone(phone);
        if(!name||digits.length<4||digits.length>15)continue;
        const id=`invitation:legacy:${access.clubId}:${String(item.id??index)}`;
        const status=item.status==="accepted"||item.status==="rejected"?item.status:"pending";
        insert(id,"invitation",{id,name,phone,clubName:String(item.clubName||"").trim().slice(0,120),sentAt:String(item.sentAt||now),status,respondedAt:item.respondedAt},`+${digits}`);
      }
      if(statements.length)await access.db.batch(statements);
      return Response.json({ok:true,imported:statements.length},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="legacy.profiles.import"){
      if(!manager)throw new ClubAccessError("Eski profil bilgilerini taşıma yetkiniz yok.",403);
      const env=await getRuntime();const rows=(Array.isArray(body.guides)?body.guides:[]).slice(0,200);let imported=0;
      for(const item of rows){
        const phone=String(item.phone||"").trim().slice(0,40);const digits=normalizePhone(phone);if(digits.length<4||digits.length>15)continue;
        const record=await findGuide(access,digits);
        if(!record)continue;
        const existing=JSON.parse(record.payload_json) as RecordPayload;const next={...existing};let changed=false;
        const identity=String(item.identity||"").trim().slice(0,24);
        if(identity&&!next.identityCiphertext){next.identityCiphertext=await encryptClubIdentity(identity,await getEncryptionSecret());changed=true}
        const photo=String(item.photo||"");
        if(photo.startsWith("data:")&&!next.photoKey){
          if(!env.BUCKET)throw new ClubAccessError("Profil fotoğrafı alanına şu anda ulaşılamıyor.",503);
          let parsed;try{parsed=parseProfilePhoto(photo)}catch(error){throw new ClubAccessError(error instanceof Error?error.message:"Profil fotoğrafı taşınamadı.",400)}
          const photoKey=`clean-v535/club-members/legacy/${crypto.randomUUID()}`;
          await env.BUCKET.put(photoKey,parsed.bytes,{httpMetadata:{contentType:parsed.contentType,cacheControl:"private, no-store"},customMetadata:{importedBy:access.userId}});
          next.photoKey=photoKey;changed=true;
        }
        if(changed){next.profileSynced=true;next.updatedAt=now;await saveRecord(access,record.id,"guide",next,record.target_phone,record.target_user_id);imported++}
      }
      return Response.json({ok:true,imported},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="attendance.invite"){
      if(!manager)throw new ClubAccessError("Katılım daveti göndermeye yetkiniz yok.",403);
      const eventId=Number(body.eventId);const userId=String(body.userId||"").trim();
      if(!Number.isSafeInteger(eventId)||eventId<=0||!userId)throw new ClubAccessError("Etkinlik ve katılımcı bilgisi gerekli.",400);
      const stored=await access.db.prepare("SELECT payload_json FROM shared_events WHERE id=? AND club_id=?").bind(eventId,access.clubId).first<{payload_json:string}>();
      if(!stored)throw new ClubAccessError("Etkinlik bulunamadı.",404);
      const event=JSON.parse(stored.payload_json) as RecordPayload;
      if(event.published!==true||event.cancelledAt||event.completedAt)throw new ClubAccessError("Yalnızca yayındaki etkinliğe davet gönderilebilir.",409);
      const participant=await access.db.prepare("SELECT name,status,approved FROM event_responses WHERE event_id=? AND user_id=?").bind(eventId,userId).first<{name:string;status:string;approved:number}>();
      if(!participant||participant.status!=="thinking")throw new ClubAccessError("Bu katılımcı artık Düşünüyorum durumunda değil.",409);
      const capacity=Math.max(0,Number(event.capacity)||0);
      const approved=await access.db.prepare("SELECT COUNT(*) AS count FROM event_responses WHERE event_id=? AND status='joining' AND approved=1").bind(eventId).first<{count:number}>();
      if(!capacity||Number(approved?.count||0)>=capacity)throw new ClubAccessError("Etkinlik kontenjanı dolu · Katılım daveti gönderilemedi.",409);
      const id=crypto.randomUUID();const sentAt=now;
      const message="Katılmak istiyorsanız yerimiz var. Etkinlik sayfasından “Katılıyorum” seçin.";
      const notification={id,title:"Etkinliğe katılmaya davetlisiniz",message,sentAt,recipients:1,recipientName:participant.name,eventId,eventName:String(event.name||"Etkinlik"),kind:"attendance-invite"};
      await saveRecord(access,"announcement:"+id,"announcement",notification,null,userId);
      return Response.json({ok:true,notification},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="announcement.create"){
      const title=String(body.title||"").trim().slice(0,70);const message=String(body.message||"").trim().slice(0,500);
      if(!title||!message)throw new ClubAccessError("Duyuru başlığı ve mesajı yazılmalı.",400);
      const id=crypto.randomUUID();const payload={id,title,message,sentAt:now,recipients:Math.max(0,Math.min(10000,Number(body.recipients)||0)),kind:"broadcast"};
      await saveRecord(access,`announcement:${id}`,"announcement",payload);
      return Response.json({ok:true,announcement:payload},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="guide.add"||body.action==="guide.resend"){
      const name=String(body.name||"").trim().slice(0,120);const phone=String(body.phone||"").trim().slice(0,40);const digits=normalizePhone(phone);const requestedEmail=String(body.email||"").trim().toLowerCase();
      if(!name||digits.length<4||digits.length>15)throw new ClubAccessError("Ad soyad ve geçerli telefon numarası gerekli.",400);
      if((body.action==="guide.add"&&!requestedEmail)||(requestedEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requestedEmail)))throw new ClubAccessError("Rehber daveti için geçerli e-posta adresi gerekli.",400);
      const guideRecordId=guideId(access.clubId,digits);
      const existing=await access.db.prepare("SELECT payload_json FROM club_records_clean_v535 WHERE club_id=? AND id IN (?,?) AND kind='guide' LIMIT 1").bind(access.clubId,guideRecordId,`guide:${digits}`).first<{payload_json:string}>();
      if(body.action==="guide.add"&&existing)throw new ClubAccessError("Bu telefon numarası zaten kayıtlı.",409);
      const old=existing?JSON.parse(existing.payload_json) as RecordPayload:{};
      const email=requestedEmail||String(old.email||"").trim().toLowerCase();
      const guide={...old,name,phone,...(email?{email}:{}),pending:true,invitationStatus:"pending"};
      await saveRecord(access,guideRecordId,"guide",guide);
      const invitationId=crypto.randomUUID();
      const invitation={id:invitationId,clubName:String(body.clubName||"").trim().slice(0,120),name,phone,...(email?{email}:{}),sentAt:now,status:"pending"};
      await saveRecord(access,`invitation:${invitationId}`,"invitation",invitation,`+${digits}`);
      return Response.json({ok:true,guide,invitation},{headers:{"cache-control":"no-store"}});
    }
    if(body.action==="guide.delete"){
      const digits=normalizePhone(String(body.phone||""));if(digits.length<4)throw new ClubAccessError("Silinecek kullanıcı bulunamadı.",400);
      await access.db.batch([
        access.db.prepare("DELETE FROM club_records_clean_v535 WHERE club_id=? AND id IN (?,?) AND kind='guide'").bind(access.clubId,guideId(access.clubId,digits),`guide:${digits}`),
        access.db.prepare("DELETE FROM club_records_clean_v535 WHERE club_id=? AND kind='invitation' AND target_phone=?").bind(access.clubId,`+${digits}`),
      ]);
      return Response.json({ok:true},{headers:{"cache-control":"no-store"}});
    }
    throw new ClubAccessError("Geçersiz kulüp işlemi.",400);
  }catch(error){return clubAccessFailure(error)}
}
