import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase-auth';
export class IdentityError extends Error {constructor(message:string,public status=401){super(message)}}

export type AuthenticatedIdentity = { id: string; email: string; phone: string; authorization: string; gender: "female"|"male"|"" };

export async function getAuthenticatedIdentity(request: Request): Promise<AuthenticatedIdentity> {
  let authorization=request.headers.get('authorization')||'';
  if(!authorization){
    const origin=request.headers.get('origin');
    if(!['GET','HEAD'].includes(request.method)&&origin!==new URL(request.url).origin)throw new IdentityError('Geçersiz istek.',403);
    const match=(request.headers.get('cookie')||'').match(/(?:^|;\s*)ct_session=([^;]+)/);
    if(match)authorization=`Bearer ${decodeURIComponent(match[1])}`;
  }
  if(!authorization.startsWith('Bearer '))throw new IdentityError('Lütfen ConnectTrail hesabınıza giriş yapın.');
  const response=await fetch(`${SUPABASE_URL}/auth/v1/user`,{headers:{authorization,apikey:SUPABASE_PUBLISHABLE_KEY},signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw new IdentityError('Oturum doğrulanamadı. Yeniden giriş yapın.');
  const user=await response.json() as {id?:string;email?:string;phone?:string;phone_confirmed_at?:string;user_metadata?:{gender?:unknown}};
  if(!user.id||!user.email)throw new IdentityError('Doğrulanmış hesap gerekli.',403);
  const gender=user.user_metadata?.gender==="female"||user.user_metadata?.gender==="male"?user.user_metadata.gender:"";
  return {id:user.id,email:user.email.trim().toLowerCase(),phone:user.phone_confirmed_at?user.phone||'': '',authorization,gender};
}

async function verifiedPhoneFor(userId: string) {
  try {
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return "";
    const row = await env.DB.prepare("SELECT phone FROM phone_verifications WHERE user_id=? AND status='verified'").bind(userId).first<{phone:string|null}>();
    return row?.phone || "";
  } catch {
    return "";
  }
}

export async function getIdentity(request:Request){
 const identity=await getAuthenticatedIdentity(request);
 const approvalResponse=await fetch(`${SUPABASE_URL}/rest/v1/account_approvals?select=status&user_id=eq.${encodeURIComponent(identity.id)}&limit=1`,{headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:identity.authorization},signal:AbortSignal.timeout(12000)});
 let approvalStatus:string|undefined;
 if(approvalResponse.ok){
  const approvals=await approvalResponse.json() as Array<{status?:string}>;
  approvalStatus=Array.isArray(approvals)?approvals[0]?.status:undefined;
 }else if(approvalResponse.status!==400&&approvalResponse.status!==404){
  throw new IdentityError('Hesap onay durumu doğrulanamadı.',503);
 }
 if(approvalStatus==='rejected')throw new IdentityError('Hesabınız yönetici tarafından reddedildi.',403);
 const phone=identity.phone||await verifiedPhoneFor(identity.id);
 if(approvalStatus!=='approved'&&!phone)throw new IdentityError('Telefon doğrulaması veya yönetici onayı gerekiyor.',403);
 return {...identity,phone};
}
export function identityFailure(error:unknown){return Response.json({error:error instanceof IdentityError?error.message:'Servise şu anda ulaşılamıyor.'},{status:error instanceof IdentityError?error.status:503,headers:{'cache-control':'no-store'}})}
