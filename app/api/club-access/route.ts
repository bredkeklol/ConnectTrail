import {getClubAccess,clubAccessFailure,ClubAccessError} from '../../club-access-server';
import {allowRequestShared} from '../../rate-limit';
export async function GET(request:Request){try{
 const access=await getClubAccess(request);
 const assistants=access.role==='owner'?(await access.db.prepare(`SELECT m.email,m.user_id AS userId,m.created_at AS createdAt,
   COALESCE(NULLIF(json_extract(p.payload_json,'$.name'),''),m.email) AS name
   FROM club_memberships m LEFT JOIN club_records_clean_v535 p ON p.club_id=m.club_id AND p.kind='member_profile' AND p.target_user_id=m.user_id
   WHERE m.club_id=? AND m.role='assistant' AND m.status='active' ORDER BY m.created_at`).bind(access.clubId).all()).results:[];
 const eligibleUsers=access.role==='owner'?(await access.db.prepare(`SELECT m.user_id AS userId,m.email,
   COALESCE(NULLIF(json_extract(p.payload_json,'$.name'),''),m.email) AS name
   FROM club_memberships m LEFT JOIN club_records_clean_v535 p ON p.club_id=m.club_id AND p.kind='member_profile' AND p.target_user_id=m.user_id
   WHERE m.club_id=? AND m.role='member' AND m.status='active' AND m.user_id IS NOT NULL AND lower(m.email)<>lower(?)
   ORDER BY name,m.email`).bind(access.clubId,access.email).all()).results:[];
 return Response.json({role:access.role,clubId:access.clubId,assistants,eligibleUsers,ownerEmail:access.role==='owner'?access.ownerEmail:undefined},{headers:{'cache-control':'no-store'}});
}catch(error){return clubAccessFailure(error)}}
export async function POST(request:Request){try{
 const access=await getClubAccess(request);
 if(access.role!=='owner')throw new ClubAccessError('Yalnızca kulüp sahibi yardımcı ekleyebilir veya kaldırabilir.',403);
 if(!(await allowRequestShared(access.db,`club-access-write:${access.userId}`,60,60_000)))throw new ClubAccessError('Çok fazla yetki değişikliği isteği yapıldı.',429);
 const body=await request.json() as {email?:string;userId?:string;action?:string};
 const email=String(body.email||'').trim().toLowerCase();
 const userId=String(body.userId||'').trim();
 if(body.action==='remove'){
   if(userId){await access.db.prepare("UPDATE club_memberships SET role='member' WHERE club_id=? AND user_id=? AND role='assistant' AND status='active'").bind(access.clubId,userId).run()}
   else {if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new ClubAccessError('Yardımcı kaydı bulunamadı.',400);await access.db.prepare("DELETE FROM club_memberships WHERE club_id=? AND email=? AND role='assistant'").bind(access.clubId,email).run();if(access.clubId==='primary-club-clean-v433')await access.db.prepare('DELETE FROM club_assistants_clean_v433 WHERE email=?').bind(email).run()}
 }
 else if(body.action==='add'){
   if(userId){
     const member=await access.db.prepare("SELECT email FROM club_memberships WHERE club_id=? AND user_id=? AND role='member' AND status='active'").bind(access.clubId,userId).first<{email:string}>();
     if(!member)throw new ClubAccessError('Yalnızca bu kulübe kayıtlı ve aktif kullanıcılar yardımcı seçilebilir.',404);
     if(userId===access.userId||member.email.trim().toLowerCase()===access.email)throw new ClubAccessError('Kulüp sahibi ve yardımcısı farklı kişiler olmalı.',400);
     await access.db.prepare("UPDATE club_memberships SET role='assistant' WHERE club_id=? AND user_id=? AND role='member' AND status='active'").bind(access.clubId,userId).run();
   } else {
     if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new ClubAccessError('Geçerli bir hesap e-posta adresi girin.',400);
     if(email===access.email)throw new ClubAccessError('Kulüp sahibi ve yardımcısı farklı kişiler olmalı.',400);
     await access.db.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,NULL,?,'assistant','active',?,?) ON CONFLICT(club_id,email) DO UPDATE SET role='assistant',status='active'").bind(crypto.randomUUID(),access.clubId,email,access.userId,new Date().toISOString()).run();
   }
 }
 else throw new ClubAccessError('Geçersiz işlem.',400);
 return Response.json({ok:true},{headers:{'cache-control':'no-store'}});
}catch(error){return clubAccessFailure(error)}}
