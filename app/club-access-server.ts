import {getIdentity,IdentityError} from './server-identity';
export class ClubAccessError extends Error { constructor(message:string, public status:number){super(message)} }
export const LEGACY_CLUB_ID='primary-club-clean-v433';
type ClubRuntimeEnv={DB?:D1Database;CLUB_OWNER_EMAIL?:string};

async function runtime(){const {env}=await import('cloudflare:workers');return env as unknown as ClubRuntimeEnv}

let legacyClubEnsured=false;

async function ensureLegacyClub(db:D1Database,ownerEmails:string[],userId:string,email:string){
  // Bootstrap/reconcile once per isolate instead of writing on every API request.
  if(legacyClubEnsured)return;
  const now=new Date().toISOString();
  const priorClub=await db.prepare('SELECT id FROM clubs WHERE id=?').bind(LEGACY_CLUB_ID).first();
  const profile=await db.prepare('SELECT name FROM club_profiles WHERE id=?').bind(LEGACY_CLUB_ID).first<{name:string}>();
  const name=profile?.name?.trim()||'ConnectTrail Kulübü';
  await db.prepare('INSERT OR IGNORE INTO clubs (id,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?)').bind(LEGACY_CLUB_ID,name,'legacy-bootstrap',now,now).run();
  if(ownerEmails.length){
    // Configured legacy owners are authoritative. Reconcile all listed
    // accounts so existing members can be promoted without changing other
    // users or removing the original owner.
    for(const ownerEmail of ownerEmails){
      await db.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?, 'owner','active','legacy-bootstrap',?) ON CONFLICT(club_id,email) DO UPDATE SET role='owner',status='active',user_id=COALESCE(club_memberships.user_id,excluded.user_id)").bind(`legacy-owner:${LEGACY_CLUB_ID}:${ownerEmail}`,LEGACY_CLUB_ID,email===ownerEmail?userId:null,ownerEmail,now).run();
    }
    const placeholders=ownerEmails.map(()=>"?").join(",");
    await db.prepare(`UPDATE club_memberships SET role='member' WHERE club_id=? AND role='owner' AND created_by='legacy-bootstrap' AND lower(email) NOT IN (${placeholders})`).bind(LEGACY_CLUB_ID,...ownerEmails).run();
  }
  if(!priorClub&&ownerEmails.length){
    const oldAssistants=await db.prepare('SELECT email,created_at,granted_by FROM club_assistants_clean_v433').all<{email:string;created_at:string;granted_by:string}>();
    for(const assistant of oldAssistants.results||[]){const assistantEmail=assistant.email.trim().toLowerCase();if(!assistantEmail||ownerEmails.includes(assistantEmail))continue;await db.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,NULL,?,'assistant','active',?,?) ON CONFLICT(club_id,email) DO NOTHING").bind(`legacy-assistant:${LEGACY_CLUB_ID}:${assistantEmail}`,LEGACY_CLUB_ID,assistantEmail,assistant.granted_by,assistant.created_at).run()}
  }
  legacyClubEnsured=true;
}

export async function getClubDirectory(request:Request){
  const user=await getIdentity(request);const env=await runtime();const db=env.DB;
  if(!db)throw new ClubAccessError('Kulüp bilgilerine şu anda ulaşılamıyor.',503);
  const email=user.email.trim().toLowerCase();const ownerEmails=(env.CLUB_OWNER_EMAIL||'').split(/[,;\s]+/).map(value=>value.trim().toLowerCase()).filter(Boolean);
  await ensureLegacyClub(db,ownerEmails,user.id,email);
  const verifiedPhone=(user.phone||'').replace(/\D/g,'');
  {
    const invitations=await db.prepare("SELECT id,club_id,payload_json FROM club_records_clean_v535 WHERE kind='invitation' AND (REPLACE(target_phone,'+','')=? OR lower(json_extract(payload_json,'$.email'))=?)").bind(verifiedPhone,email).all<{id:string;club_id:string;payload_json:string}>();
    for(const invitation of invitations.results||[]){let status='';try{status=String((JSON.parse(invitation.payload_json) as {status?:string}).status||'')}catch{};if(status!=='pending'&&status!=='accepted')continue;const now=new Date().toISOString();await db.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?,'member','active','invitation',?) ON CONFLICT(club_id,email) DO NOTHING").bind(`invited:${invitation.club_id}:${user.id}`,invitation.club_id,user.id,email,now).run()}
  }
  const rows=await db.prepare("SELECT c.id,c.name,m.role,m.status FROM club_memberships m JOIN clubs c ON c.id=m.club_id WHERE (m.user_id=? OR m.email=?) AND m.status='active' ORDER BY c.created_at,c.name").bind(user.id,email).all<{id:string;name:string;role:string;status:string}>();
  const memberships=(rows.results||[]).map(row=>({id:row.id,name:row.name,role:row.role,status:row.status}));
  const requested=request.headers.get('x-connecttrail-club-id')?.trim()||'';
  const active=requested?memberships.find(club=>club.id===requested):memberships.length===1?memberships[0]:undefined;
  return {db,user,email,ownerEmail:ownerEmails[0]||'',memberships,activeClubId:active?.id||null};
}

export async function getPublicClubDirectory(request:Request){
  const user=await getIdentity(request);const env=await runtime();const db=env.DB;
  if(!db)throw new ClubAccessError('Kulüp bilgilerine şu anda ulaşılamıyor.',503);
  const email=user.email.trim().toLowerCase();
  const rows=await db.prepare(`SELECT c.id,COALESCE(NULLIF(trim(p.name),''),c.name) AS name,COALESCE(p.country,'') AS country,COALESCE(p.province,'') AS province,COALESCE(p.district,'') AS district,
    (SELECT COUNT(*) FROM club_memberships cm WHERE cm.club_id=c.id AND cm.status='active') AS members,
    mine.status AS membershipStatus
    FROM clubs c LEFT JOIN club_profiles p ON p.id=c.id
    LEFT JOIN club_memberships mine ON mine.club_id=c.id AND lower(mine.email)=?
    ORDER BY name`).bind(email).all<{id:string;name:string;country:string;province:string;district:string;members:number;membershipStatus:string|null}>();
  const eventRows=await db.prepare("SELECT club_id,payload_json FROM shared_events WHERE json_valid(payload_json) AND json_extract(payload_json,'$.completedAt') IS NOT NULL AND COALESCE(json_extract(payload_json,'$.cancelledAt'),'')=''").all<{club_id:string;payload_json:string}>();
  const eventStats=new Map<string,{walks:number;kilometers:number}>();
  for(const event of eventRows.results||[]){
    try{
      const payload=JSON.parse(event.payload_json) as Record<string,unknown>;
      if(!payload.completedAt||payload.cancelledAt)continue;
      let distance=Number(payload.routeDistanceKm);
      if(!Number.isFinite(distance)||distance<=0){
        distance=0;let previous:{lat:number;lon:number}|null=null;
        const points=Array.isArray(payload.routePoints)?payload.routePoints:[];
        for(const point of points){
          if(!point||typeof point!=="object")continue;
          const lat=Number((point as {lat?:unknown}).lat),lon=Number((point as {lon?:unknown}).lon);
          if(!Number.isFinite(lat)||!Number.isFinite(lon))continue;
          if(previous){const rad=Math.PI/180;const dLat=(lat-previous.lat)*rad,dLon=(lon-previous.lon)*rad;const h=Math.sin(dLat/2)**2+Math.cos(previous.lat*rad)*Math.cos(lat*rad)*Math.sin(dLon/2)**2;distance+=6371*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h));}
          previous={lat,lon};
        }
      }
      const current=eventStats.get(event.club_id)||{walks:0,kilometers:0};
      current.walks+=1;current.kilometers+=Number.isFinite(distance)?distance:0;eventStats.set(event.club_id,current);
    }catch{/* Bozuk etkinlik kaydı istatistiğe katılmaz. */}
  }
  const scoreColumns = "json_type(payload_json,'$.organization') IN ('integer','real') AND json_type(payload_json,'$.guidance') IN ('integer','real') AND json_type(payload_json,'$.safety') IN ('integer','real') AND json_type(payload_json,'$.routeMatch') IN ('integer','real') AND json_type(payload_json,'$.satisfaction') IN ('integer','real')";
  const reviewRows=await db.prepare(`SELECT club_id,
    SUM(CASE WHEN ${scoreColumns} THEN 1 ELSE 0 END) AS count,
    SUM(CASE WHEN ${scoreColumns} THEN (json_extract(payload_json,'$.organization')+json_extract(payload_json,'$.guidance')+json_extract(payload_json,'$.safety')+json_extract(payload_json,'$.routeMatch')+json_extract(payload_json,'$.satisfaction'))/5.0 ELSE 0 END) AS score
    FROM club_records_clean_v535 WHERE kind='club_review' AND json_valid(payload_json) GROUP BY club_id`).all<{club_id:string;count:number;score:number}>();
  const reviewStats=new Map((reviewRows.results||[]).map(row=>[row.club_id,{count:Number(row.count)||0,score:Number(row.score)||0}]));
  return (rows.results||[]).map(row=>{
    const stat=reviewStats.get(row.id);const events=eventStats.get(row.id);
    return {id:row.id,name:row.name,country:row.country,province:row.province,district:row.district,members:Number(row.members)||0,walks:events?.walks||0,kilometers:events?Math.round(events.kilometers*10)/10:0,rating:stat&&stat.count?Math.round((stat.score/stat.count)*10)/10:0,reviews:stat?.count||0,membershipStatus:row.membershipStatus||null};
  });
}

export async function createClub(db:D1Database,user:{id:string;email:string},name:string){
  const id=`club_${crypto.randomUUID()}`;const now=new Date().toISOString();const cleanName=name.trim().slice(0,120);
  await db.batch([
    db.prepare('INSERT INTO clubs (id,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?)').bind(id,cleanName,user.id,now,now),
    db.prepare('INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?,\'owner\',\'active\',?,?)').bind(crypto.randomUUID(),id,user.id,user.email,user.id,now),
    db.prepare('INSERT INTO club_profiles (id,name,manager_name,description,phone,email,country,province,district,instagram,facebook,updated_at) VALUES (?,?,\'\',\'\',\'\',?,\'\',\'\',\'\',\'\',\'\',?)').bind(id,cleanName,user.email,now),
  ]);
  return {id,name:cleanName,role:'owner',status:'active'};
}

export async function getClubAccess(request:Request) {
  const directory=await getClubDirectory(request);
  const requested=request.headers.get('x-connecttrail-club-id')?.trim()||'';
  if(requested&&!directory.memberships.some(club=>club.id===requested))throw new ClubAccessError('Bu kulübe erişim üyeliğiniz bulunmuyor.',403);
  if(!requested&&directory.memberships.length>1)throw new ClubAccessError('İşlem yapmadan önce çalışacağınız kulübü seçin.',409);
  const active=requested?directory.memberships.find(club=>club.id===requested):directory.memberships[0];
  if(!active)throw new ClubAccessError('Bu hesap için erişilebilir kulüp bulunamadı.',403);
  return {db:directory.db,userId:directory.user.id,email:directory.email,phone:directory.user.phone,ownerEmail:active.role==='owner'?directory.email:undefined,role:active.role as 'owner'|'assistant'|'member',clubId:active.id};
}
export function clubAccessFailure(error:unknown){return Response.json({error:(error instanceof ClubAccessError||error instanceof IdentityError)?error.message:'İşlem tamamlanamadı. Lütfen tekrar deneyin.'},{status:(error instanceof ClubAccessError||error instanceof IdentityError)?error.status:503,headers:{'cache-control':'no-store'}})}
