import {getIdentity,IdentityError} from '../../server-identity';
import {clubAccessFailure,getClubAccess,ClubAccessError} from '../../club-access-server';
import {allowRequestShared} from '../../rate-limit';

type MembershipRow={id:string;club_id:string;user_id:string|null;email:string;role:string;status:string;created_at:string};
const noStore={"cache-control":"no-store"};

async function runtime(){const {env}=await import('cloudflare:workers');return env as unknown as {DB?:D1Database}}
function cleanText(value:unknown,max:number){return String(value||'').trim().slice(0,max)}

export async function GET(request:Request){
  try{
    const url=new URL(request.url);
    if(url.searchParams.get('scope')==='manager'){
      const access=await getClubAccess(request);
      if(access.role!=='owner'&&access.role!=='assistant')throw new ClubAccessError('Üyelik başvurularını yalnızca kulüp yöneticileri görüntüleyebilir.',403);
      const rows=await access.db.prepare("SELECT id,payload_json,created_at FROM club_records_clean_v535 WHERE club_id=? AND kind='membership_request' ORDER BY created_at DESC LIMIT 500").bind(access.clubId).all<{id:string;payload_json:string;created_at:string}>();
      const requests=(rows.results||[]).flatMap(row=>{try{const payload=JSON.parse(row.payload_json) as Record<string,unknown>;return [{id:row.id,userId:String(payload.userId||''),name:String(payload.name||'Katılımcı'),email:String(payload.email||''),phone:String(payload.phone||''),requestedAt:String(payload.requestedAt||row.created_at),status:String(payload.status||'pending')}]}catch{return []}});
      return Response.json({requests},{headers:noStore});
    }
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new ClubAccessError('Kulüp bilgilerine şu anda ulaşılamıyor.',503);
    const clubId=cleanText(url.searchParams.get('clubId'),160);if(!clubId)throw new ClubAccessError('Kulüp seçilmedi.',400);
    const row=await env.DB.prepare('SELECT status,role FROM club_memberships WHERE club_id=? AND (user_id=? OR lower(email)=?) ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'pending\' THEN 1 ELSE 2 END LIMIT 1').bind(clubId,identity.id,identity.email.trim().toLowerCase()).first<{status:string;role:string}>();
    return Response.json({status:row?.status||null,role:row?.role||null},{headers:noStore});
  }catch(error){return clubAccessFailure(error)}
}

export async function POST(request:Request){
  try{
    const body=await request.json() as {action?:string;clubId?:unknown;name?:unknown;phone?:unknown;userId?:unknown;status?:unknown};
    const action=cleanText(body.action,32);
    if(action==='request'||action==='leave'){
      const identity=await getIdentity(request);const env=await runtime();const db=env.DB;if(!db)throw new ClubAccessError('Kulüp bilgilerine şu anda ulaşılamıyor.',503);
      if(!(await allowRequestShared(db,`membership-request:${identity.id}`,30,60_000)))throw new ClubAccessError('Çok fazla üyelik isteği yapıldı.',429);
      const clubId=cleanText(body.clubId,160);if(!clubId)throw new ClubAccessError('Kulüp seçilmedi.',400);
      const club=await db.prepare('SELECT id,name FROM clubs WHERE id=?').bind(clubId).first<{id:string;name:string}>();if(!club)throw new ClubAccessError('Kulüp bulunamadı.',404);
      const email=identity.email.trim().toLowerCase();if(!email)throw new IdentityError('Doğrulanmış e-posta adresi bulunamadı.',400);
      const existing=await db.prepare('SELECT id,role,status,created_at FROM club_memberships WHERE club_id=? AND lower(email)=?').bind(clubId,email).first<MembershipRow>();
      const now=new Date().toISOString();
      if(action==='leave'){
        if(existing?.role==='owner')throw new ClubAccessError('Kulüp sahibi üyeliğini bu ekrandan sonlandıramaz.',409);
        if(existing)await db.prepare("UPDATE club_memberships SET status='left' WHERE club_id=? AND lower(email)=?").bind(clubId,email).run();
        await db.prepare("UPDATE club_records_clean_v535 SET payload_json=json_set(payload_json,'$.status','left'),updated_at=? WHERE club_id=? AND kind='membership_request' AND id=?").bind(now,clubId,`membership-request:${clubId}:${identity.id}`).run();
        return Response.json({status:'left'},{headers:noStore});
      }
      if(existing?.status==='active')return Response.json({status:'active'},{headers:noStore});
      const name=cleanText(body.name,120)||email;
      const phone=cleanText(body.phone||identity.phone,40);
      await db.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?, 'member','pending',?,?) ON CONFLICT(club_id,email) DO UPDATE SET user_id=excluded.user_id,role='member',status='pending',created_by=excluded.created_by,created_at=excluded.created_at").bind(crypto.randomUUID(),clubId,identity.id,email,identity.id,now).run();
      const requestId=`membership-request:${clubId}:${identity.id}`;const payload={userId:identity.id,name,email,phone,clubName:club.name,status:'pending',requestedAt:now};
      await db.prepare("INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?, 'membership_request',?,?,?, ?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,target_user_id=excluded.target_user_id,target_phone=excluded.target_phone,updated_at=excluded.updated_at WHERE club_records_clean_v535.club_id=excluded.club_id").bind(requestId,clubId,JSON.stringify(payload),identity.id,phone,identity.id,now,now).run();
      return Response.json({status:'pending'},{status:existing?200:201,headers:noStore});
    }
    if(action==='decide'){
      const access=await getClubAccess(request);
      if(access.role!=='owner'&&access.role!=='assistant')throw new ClubAccessError('Üyelik başvurularını yalnızca kulüp yöneticileri değerlendirebilir.',403);
      if(!(await allowRequestShared(access.db,`membership-decide:${access.userId}`,120,60_000)))throw new ClubAccessError('Çok fazla üyelik kararı isteği yapıldı.',429);
      const userId=cleanText(body.userId,160);const status=cleanText(body.status,16);if(!userId||!(status==='approved'||status==='rejected'))throw new ClubAccessError('Geçersiz üyelik kararı.',400);
      const row=await access.db.prepare("SELECT id,email,status FROM club_memberships WHERE club_id=? AND user_id=? AND role='member'").bind(access.clubId,userId).first<{id:string;email:string;status:string}>();
      if(!row||row.status!=='pending')throw new ClubAccessError('Bekleyen üyelik başvurusu bulunamadı.',404);
      const next=status==='approved'?'active':'rejected';const now=new Date().toISOString();
      await access.db.prepare('UPDATE club_memberships SET status=? WHERE id=? AND club_id=?').bind(next,row.id,access.clubId).run();
      const requestId=`membership-request:${access.clubId}:${userId}`;
      await access.db.prepare("UPDATE club_records_clean_v535 SET payload_json=json_set(payload_json,'$.status',?),updated_at=? WHERE club_id=? AND id=? AND kind='membership_request'").bind(status,now,access.clubId,requestId).run();
      return Response.json({status},{headers:noStore});
    }
    throw new ClubAccessError('Geçersiz üyelik işlemi.',400);
  }catch(error){return clubAccessFailure(error)}
}
