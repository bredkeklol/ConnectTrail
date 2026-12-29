import {getIdentity} from '../../server-identity';
import {allowRequestShared} from '../../rate-limit';
import {ClubAccessError,clubAccessFailure} from '../../club-access-server';
import {decryptClubIdentity,encryptClubIdentity,parseProfilePhoto} from '../../club-data-security';
import {supabaseLoadAccountProfile,supabaseSaveAccountProfile,supabaseUpdateUserMetadata} from '../../supabase-auth';

type MemberProfile={name:string;phone:string;countryCode:string;email:string;identityCiphertext:string;photoKey:string;gender?:string;updatedAt:string};
const normalizeGender=(value:unknown)=>(value==='female'||value==='male'?value:'') as ''|'female'|'male';
const noStore={"cache-control":"no-store"};
const normalizePhone=(value:string)=>value.replace(/\D/g,"");
const profileId=(clubId:string,userId:string)=>`member_profile:${clubId}:${userId}`;
const photoUrl=(id:string,clubId:string)=>`/api/member-profile/photo?photoFor=${encodeURIComponent(id)}&clubId=${encodeURIComponent(clubId)}`;
const accountPhotoKey=(userId:string)=>`clean-v535/member-profile/${userId}/avatar`;
const accountPhotoUrl=(userId:string)=>`/api/member-profile/photo?userId=${encodeURIComponent(userId)}`;
async function runtime(){const {env}=await import('cloudflare:workers');return env as unknown as {DB?:D1Database;BUCKET?:R2Bucket;CLUB_DATA_ENCRYPTION_KEY?:string}}
async function secret(){const env=await runtime();if(!env.CLUB_DATA_ENCRYPTION_KEY)throw new ClubAccessError('Profil bilgileri şu anda eşitlenemiyor.',503);return env.CLUB_DATA_ENCRYPTION_KEY}

export async function GET(request:Request){
  try{
    const identity=await getIdentity(request);const env=await runtime();if(!env.DB)throw new ClubAccessError('Profil bilgilerine şu anda ulaşılamıyor.',503);
    const rows=await env.DB.prepare(`SELECT r.id,r.club_id,r.payload_json,r.updated_at FROM club_memberships m
      JOIN club_records_clean_v535 r ON r.club_id=m.club_id AND r.kind='member_profile'
        AND ((m.user_id IS NOT NULL AND r.target_user_id=m.user_id) OR lower(json_extract(r.payload_json,'$.email'))=lower(m.email))
      WHERE m.status='active' AND (m.user_id=? OR lower(m.email)=?) ORDER BY r.updated_at DESC`).bind(identity.id,identity.email).all<{id:string;club_id:string;payload_json:string;updated_at:string}>();
    const row=(rows.results||[])[0];
    const accountProfile=await supabaseLoadAccountProfile(identity.authorization.slice(7),identity.id).catch(()=>null);
    if(!row){
      if(!accountProfile)return Response.json({memberProfile:null},{headers:noStore});
      const memberProfile:Record<string,string>={email:identity.email};
      if(accountProfile.full_name)memberProfile.name=accountProfile.full_name;
      if(accountProfile.phone)memberProfile.phone=accountProfile.phone;
      if(accountProfile.avatar_url)memberProfile.photo=accountProfile.avatar_url;
      if(identity.gender)memberProfile.gender=identity.gender;
      return Response.json({memberProfile},{headers:noStore});
    }
    const profile=JSON.parse(row.payload_json) as MemberProfile;const identityValue=profile.identityCiphertext?await decryptClubIdentity(profile.identityCiphertext,await secret()):'';
    const memberProfile={name:profile.name,phone:profile.phone,countryCode:profile.countryCode,email:profile.email,identity:identityValue,gender:normalizeGender(profile.gender)||normalizeGender(identity.gender),photo:accountProfile?.avatar_url||profile.photoKey&&photoUrl(row.id,row.club_id)||'',updatedAt:profile.updatedAt||row.updated_at};
    return Response.json({memberProfile},{headers:noStore});
  }catch(error){return clubAccessFailure(error)}
}

export async function POST(request:Request){
  try{
    const length=Number(request.headers.get('content-length')||0);if(length>8*1024*1024)throw new ClubAccessError('İstek 8 MB boyut sınırını aşıyor.',413);
    const body=await request.json() as {name?:unknown;phone?:unknown;countryCode?:unknown;email?:unknown;identity?:unknown;photo?:unknown;gender?:unknown};
    const identity=await getIdentity(request);const env=await runtime();const db=env.DB;if(!db)throw new ClubAccessError('Profil bilgilerine şu anda ulaşılamıyor.',503);
    if(!(await allowRequestShared(db,`member-profile-write:${identity.id}`,60,60_000)))throw new ClubAccessError('Çok fazla profil güncelleme isteği yapıldı.',429);
    const name=String(body.name||'').trim().slice(0,120);const phone=String(body.phone||'').trim().slice(0,40);const countryCode=String(body.countryCode||'TR').trim().slice(0,2).toUpperCase();const email=identity.email.trim().slice(0,254).toLowerCase();const nationalId=String(body.identity||'').trim().slice(0,24);
    if(!name||normalizePhone(phone).length<4||normalizePhone(phone).length>15)throw new ClubAccessError('Ad soyad ve geçerli telefon numarası gerekli.',400);
    if(countryCode==='TR'&&nationalId&&!/^\d{11}$/.test(nationalId))throw new ClubAccessError('T.C. kimlik numarası 11 rakam olmalıdır.',400);
    // Older approved memberships can have a verified email but no linked user_id.
    // Reconcile those rows before writing so club lists can match the profile by id.
    await db.prepare("UPDATE club_memberships SET user_id=? WHERE status='active' AND lower(email)=? AND (user_id IS NULL OR user_id=?)").bind(identity.id,identity.email,identity.id).run();
    const memberships=await db.prepare("SELECT club_id FROM club_memberships WHERE status='active' AND (user_id=? OR lower(email)=?) ORDER BY created_at").bind(identity.id,identity.email).all<{club_id:string}>();
    const clubIds=[...new Set((memberships.results||[]).map(row=>row.club_id))];const now=new Date().toISOString();
    const current=await Promise.all(clubIds.map(async clubId=>{
      const row=await db.prepare("SELECT id,payload_json FROM club_records_clean_v535 WHERE club_id=? AND kind='member_profile' AND (target_user_id=? OR lower(json_extract(payload_json,'$.email'))=?) ORDER BY updated_at DESC LIMIT 1").bind(clubId,identity.id,identity.email).first<{id:string;payload_json:string}>();
      return {clubId,row};
    }));
    const previousKeys=current.map(item=>{try{return String((JSON.parse(item.row?.payload_json||'{}') as MemberProfile).photoKey||'')}catch{return ''}}).filter(Boolean);
    let previousGender=normalizeGender(identity.gender);
    for(const item of current){if(previousGender)break;try{previousGender=normalizeGender((JSON.parse(item.row?.payload_json||'{}') as MemberProfile).gender)}catch{}}
    const gender=body.gender===undefined?previousGender:normalizeGender(body.gender);
    const globalKey=accountPhotoKey(identity.id);let photoKey=previousKeys[0]||'';let avatarUrl='';
    if(typeof body.photo==='string'&&body.photo.startsWith('data:')){
      if(!env.BUCKET)throw new ClubAccessError('Profil fotoğrafı alanına şu anda ulaşılamıyor.',503);
      let parsed;try{parsed=parseProfilePhoto(body.photo)}catch(error){throw new ClubAccessError(error instanceof Error?error.message:'Geçerli bir fotoğraf seçin.',400)}
      await env.BUCKET.put(globalKey,parsed.bytes,{httpMetadata:{contentType:parsed.contentType,cacheControl:'private, no-store'},customMetadata:{userId:identity.id}});photoKey=globalKey;avatarUrl=accountPhotoUrl(identity.id);
    }else if(body.photo===''){photoKey='';avatarUrl=''}
    else if(typeof body.photo==='string'&&body.photo===accountPhotoUrl(identity.id)){photoKey=globalKey;avatarUrl=accountPhotoUrl(identity.id)}
    else if(typeof body.photo==='string'&&body.photo.startsWith('/api/club-data?photoFor='))avatarUrl=body.photo;
    else if(typeof body.photo==='string'&&body.photo.startsWith('/api/member-profile/photo?photoFor='))avatarUrl=body.photo;
    else if(typeof body.photo==='string')throw new ClubAccessError('Profil fotoğrafı biçimi geçersiz.',400);
    const memberProfile:MemberProfile={name,phone,countryCode,email,identityCiphertext:await encryptClubIdentity(nationalId,await secret()),photoKey,gender,updatedAt:now};
    await supabaseSaveAccountProfile(identity.authorization.slice(7),{id:identity.id,full_name:name,phone,avatar_url:avatarUrl});
    await supabaseUpdateUserMetadata(identity.authorization.slice(7),{gender}).catch(()=>{});
    if(clubIds.length){
      const statements=[] as ReturnType<typeof db.prepare>[];
      for(const item of current){
        const id=profileId(item.clubId,identity.id);
        statements.push(db.prepare("INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?, 'member_profile',?,?,NULL,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,target_user_id=excluded.target_user_id,updated_at=excluded.updated_at WHERE club_records_clean_v535.club_id=excluded.club_id").bind(id,item.clubId,JSON.stringify(memberProfile),identity.id,identity.id,now,now));
        const guide=await db.prepare("SELECT id,payload_json,target_phone FROM club_records_clean_v535 WHERE club_id=? AND kind='guide' AND (target_user_id=? OR lower(json_extract(payload_json,'$.email'))=?) LIMIT 1").bind(item.clubId,identity.id,identity.email).first<{id:string;payload_json:string;target_phone:string|null}>();
        if(guide){let prior:Record<string,unknown>={};try{prior=JSON.parse(guide.payload_json)}catch{};statements.push(db.prepare("UPDATE club_records_clean_v535 SET payload_json=?,target_user_id=?,updated_at=? WHERE club_id=? AND id=? AND kind='guide'").bind(JSON.stringify({...prior,name,identityCiphertext:memberProfile.identityCiphertext,photoKey,profileSynced:true,updatedAt:now}),identity.id,now,item.clubId,guide.id))}
        const noticeId=`admin_notification:${item.clubId}:${identity.id}`;
        statements.push(db.prepare("INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?, 'admin_notification', ?, NULL, NULL, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at WHERE club_records_clean_v535.club_id=excluded.club_id").bind(noticeId,item.clubId,JSON.stringify({id:Date.now(),kind:"member-profile-update",name,message:`${name} profil bilgilerini güncelledi. Güncel bilgiler kulüp üye kaydına işlendi.`,clubs:clubIds,updatedAt:now}),identity.id,now,now));
      }
      await db.batch(statements);
    }
    if(env.BUCKET){for(const oldKey of new Set(previousKeys)){if(oldKey&&oldKey!==photoKey)await env.BUCKET.delete(oldKey).catch(()=>{})}if(!photoKey&&body.photo==='')await env.BUCKET.delete(globalKey).catch(()=>{})}
    const result={name,phone,countryCode,email,identity:nationalId,gender,photo:avatarUrl||'',updatedAt:now};
    return Response.json({ok:true,linkedToClub:clubIds.length>0,memberProfile:result},{headers:noStore});
  }catch(error){return clubAccessFailure(error)}
}
