import {getIdentity,IdentityError} from '../../../server-identity';
import {ClubAccessError,clubAccessFailure} from '../../../club-access-server';

type PhotoRuntime={DB?:D1Database;BUCKET?:R2Bucket};
type PhotoRecord={kind:string;payload_json:string;target_user_id:string|null};
async function runtime(){const {env}=await import('cloudflare:workers');return env as unknown as PhotoRuntime}

export async function GET(request:Request){
  try{
    const url=new URL(request.url);const userId=url.searchParams.get('userId')?.trim()||'';const photoFor=url.searchParams.get('photoFor')?.trim()||'';const clubId=url.searchParams.get('clubId')?.trim()||'';
    if(userId){
      const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new ClubAccessError('Profil fotoğrafı deposuna şu anda ulaşılamıyor.',503);
      let allowed=identity.id===userId;
      if(!allowed){const access=await env.DB.prepare(`SELECT 1 AS allowed FROM club_memberships manager
        JOIN club_memberships member ON member.club_id=manager.club_id
        WHERE manager.user_id=? AND manager.status='active' AND manager.role IN ('owner','assistant')
          AND member.user_id=? AND member.status='active' LIMIT 1`).bind(identity.id,userId).first<{allowed:number}>();allowed=Boolean(access)}
      if(!allowed)throw new ClubAccessError('Bu profil fotoğrafına erişim izniniz yok.',403);
      if(!env.BUCKET)throw new ClubAccessError('Profil fotoğrafı deposuna şu anda ulaşılamıyor.',503);
      const object=await env.BUCKET.get(`clean-v535/member-profile/${userId}/avatar`);if(!object)throw new ClubAccessError('Profil fotoğrafı bulunamadı.',404);
      const headers=new Headers();object.writeHttpMetadata(headers);headers.set('cache-control','private, no-store');headers.set('x-content-type-options','nosniff');
      return new Response(object.body,{headers});
    }
    if(!photoFor||!clubId)throw new ClubAccessError('Profil fotoğrafı bulunamadı.',404);
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new ClubAccessError('Profil bilgilerine şu anda ulaşılamıyor.',503);
    const membership=await env.DB.prepare("SELECT role FROM club_memberships WHERE club_id=? AND status='active' AND (user_id=? OR lower(email)=?) LIMIT 1").bind(clubId,identity.id,identity.email).first<{role:string}>();
    if(!membership)throw new ClubAccessError('Bu kulübün fotoğrafına erişim izniniz yok.',403);
    const row=await env.DB.prepare("SELECT kind,payload_json,target_user_id FROM club_records_clean_v535 WHERE club_id=? AND id=? AND kind='member_profile'").bind(clubId,photoFor).first<PhotoRecord>();
    if(!row)throw new ClubAccessError('Profil fotoğrafı bulunamadı.',404);
    let profile:Record<string,unknown>={};try{profile=JSON.parse(row.payload_json)}catch{throw new ClubAccessError('Profil fotoğrafı kaydı okunamadı.',503)}
    const manager=membership.role==='owner'||membership.role==='assistant';
    const ownsRecord=row.target_user_id===identity.id||String(profile.email||'').trim().toLowerCase()===identity.email;
    if(!manager&&!ownsRecord)throw new ClubAccessError('Bu profil fotoğrafına erişim izniniz yok.',403);
    const key=String(profile.photoKey||'');if(!key)throw new ClubAccessError('Profil fotoğrafı bulunamadı.',404);
    if(!env.BUCKET)throw new ClubAccessError('Profil fotoğrafı deposuna şu anda ulaşılamıyor.',503);
    const object=await env.BUCKET.get(key);if(!object)throw new ClubAccessError('Profil fotoğrafı bulunamadı.',404);
    const headers=new Headers();object.writeHttpMetadata(headers);headers.set('cache-control','private, no-store');headers.set('x-content-type-options','nosniff');
    return new Response(object.body,{headers});
  }catch(error){return clubAccessFailure(error)}
}
