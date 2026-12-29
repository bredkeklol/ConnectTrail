import {getClubAccess,clubAccessFailure,ClubAccessError} from '../../club-access-server';
import {getIdentity,IdentityError} from '../../server-identity';
import {parseProfilePhoto} from '../../club-data-security';

type LogoRuntime={DB?:D1Database;BUCKET?:R2Bucket};
async function runtime(){const {env}=await import('cloudflare:workers');return env as unknown as LogoRuntime}
const objectKey=(clubId:string)=>`clean-v535/club-logo/${clubId}/logo`;
const logoUrl=(clubId:string,revision:string|number)=>`/api/club-logo?clubId=${encodeURIComponent(clubId)}&v=${encodeURIComponent(String(revision))}`;
async function getAccess(request:Request){
  const url=new URL(request.url);const clubId=url.searchParams.get('clubId')?.trim()||'';
  if(!clubId||request.headers.get('x-connecttrail-club-id'))return getClubAccess(request);
  const headers=new Headers(request.headers);headers.set('x-connecttrail-club-id',clubId);
  return getClubAccess(new Request(request,{headers}));
}
function requireManager(access:Awaited<ReturnType<typeof getClubAccess>>){if(access.role!=='owner'&&access.role!=='assistant')throw new ClubAccessError('Kulüp logosunu yalnızca kulüp yöneticisi değiştirebilir.',403)}

export async function GET(request:Request){
  try{
    const env=await runtime();if(!env.DB||!env.BUCKET)throw new ClubAccessError('Kulüp logosu deposuna şu anda ulaşılamıyor.',503);
    const url=new URL(request.url);let clubId=url.searchParams.get('clubId')?.trim()||'';
    if(url.searchParams.get('meta')==='1'){
      await getIdentity(request);
      if(!clubId){const access=await getClubAccess(request);clubId=access.clubId}
    }else if(!clubId){
      await getIdentity(request);const access=await getClubAccess(request);clubId=access.clubId;
    }
    const club=await env.DB.prepare('SELECT id FROM clubs WHERE id=?').bind(clubId).first<{id:string}>();if(!club)throw new ClubAccessError('Kulüp bulunamadı.',404);
    const key=objectKey(clubId);
    if(url.searchParams.get('meta')==='1'){
      const object=await env.BUCKET.head(key);
      return Response.json({url:object?logoUrl(clubId,object.etag||object.uploaded.toISOString()):'',updatedAt:object?.uploaded.toISOString()||''},{headers:{'cache-control':'private, no-store'}});
    }
    const object=await env.BUCKET.get(key);if(!object)throw new ClubAccessError('Kulüp logosu bulunamadı.',404);
    // Club logos are public branding assets served through versioned URLs (?v=).
    const headers=new Headers();object.writeHttpMetadata(headers);headers.set('cache-control','public, max-age=3600');headers.set('x-content-type-options','nosniff');
    return new Response(object.body,{headers});
  }catch(error){return error instanceof IdentityError?Response.json({error:error.message},{status:error.status,headers:{'cache-control':'no-store'}}):clubAccessFailure(error)}
}

export async function POST(request:Request){
  try{
    const access=await getAccess(request);requireManager(access);const env=await runtime();if(!env.BUCKET)throw new ClubAccessError('Kulüp logosu deposuna şu anda ulaşılamıyor.',503);
    const contentLength=Number(request.headers.get('content-length')||0);if(contentLength>8*1024*1024)throw new ClubAccessError('Logo isteği boyut sınırını aşıyor.',413);
    const body=await request.json() as {image?:unknown};if(typeof body.image!=='string')throw new ClubAccessError('Kaydedilecek logo seçilmedi.',400);
    let image;try{image=parseProfilePhoto(body.image)}catch(error){throw new ClubAccessError(error instanceof Error?error.message:'Geçerli bir logo seçin.',400)}
    const key=objectKey(access.clubId);const uploadedAt=new Date().toISOString();
    await env.BUCKET.put(key,image.bytes,{httpMetadata:{contentType:image.contentType,cacheControl:'private, no-store'},customMetadata:{updatedAt:uploadedAt,updatedBy:access.userId}});
    return Response.json({url:logoUrl(access.clubId,uploadedAt),updatedAt:uploadedAt},{headers:{'cache-control':'no-store'}});
  }catch(error){return clubAccessFailure(error)}
}

export async function DELETE(request:Request){
  try{
    const access=await getAccess(request);requireManager(access);const env=await runtime();if(!env.BUCKET)throw new ClubAccessError('Kulüp logosu deposuna şu anda ulaşılamıyor.',503);
    await env.BUCKET.delete(objectKey(access.clubId));return Response.json({ok:true},{headers:{'cache-control':'no-store'}});
  }catch(error){return clubAccessFailure(error)}
}
