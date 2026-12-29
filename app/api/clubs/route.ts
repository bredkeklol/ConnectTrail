import {clubAccessFailure,createClub,getClubDirectory,getPublicClubDirectory} from '../../club-access-server';
import {IdentityError} from '../../server-identity';
import {allowRequestShared} from '../../rate-limit';

export async function GET(request:Request){
  try{
    if(new URL(request.url).searchParams.get('directory')==='1'){
      const clubs=await getPublicClubDirectory(request);
      return Response.json({clubs},{headers:{'cache-control':'no-store'}});
    }
    const directory=await getClubDirectory(request);
    const requested=request.headers.get('x-connecttrail-club-id')?.trim()||'';
    const activeClubId=requested&&directory.memberships.some(club=>club.id===requested)?requested:directory.activeClubId;
    return Response.json({clubs:directory.memberships,activeClubId},{headers:{'cache-control':'no-store'}});
  }catch(error){return clubAccessFailure(error)}
}

export async function POST(request:Request){
  try{
    const directory=await getClubDirectory(request);
    if(!(await allowRequestShared(directory.db,`clubs-create:${directory.user.id}`,10,60_000)))throw new IdentityError("Çok fazla kulüp oluşturma isteği yapıldı. Lütfen kısa süre sonra deneyin.",429);
    const body=await request.json() as {name?:unknown;ensureExisting?:unknown};
    const name=String(body.name||"").trim();
    if(name.length<2||name.length>120)throw new IdentityError('Kulüp adı 2 ile 120 karakter arasında olmalı.',400);
    if(body.ensureExisting===true){
      const existing=await directory.db.prepare("SELECT c.id,c.name,m.role FROM club_memberships m JOIN clubs c ON c.id=m.club_id WHERE m.status='active' AND (m.user_id=? OR lower(m.email)=?) AND m.role IN ('owner','assistant') ORDER BY c.created_at LIMIT 1").bind(directory.user.id,directory.email).first<{id:string;name:string;role:string}>();
      if(existing)return Response.json({club:{id:existing.id,name:existing.name,role:existing.role,status:'active'},existing:true},{status:200,headers:{'cache-control':'no-store'}});
    }
    const club=await createClub(directory.db,{id:directory.user.id,email:directory.email},name);
    return Response.json({club},{status:201,headers:{'cache-control':'no-store'}});
  }catch(error){return clubAccessFailure(error)}
}
