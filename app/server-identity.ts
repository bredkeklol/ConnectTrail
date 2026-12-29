import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase-auth';
import { ACCESS_COOKIE, publicUserFromSupabaseUser, readCookie, type PublicUser } from './auth-cookies';

export class IdentityError extends Error {constructor(message:string,public status=401){super(message)}}

export type AuthenticatedIdentity = {
  id: string;
  email: string;
  phone: string;
  authorization: string;
  gender: "female"|"male"|"";
  fullName: string;
  accountType: "participant"|"club";
  clubName: string;
};

type SupabaseUserPayload = {id?:string;email?:string;phone?:string;phone_confirmed_at?:string;user_metadata?:{gender?:unknown;full_name?:unknown;account_type?:unknown;club_name?:unknown}};
const USER_CACHE_TTL_SECONDS = 5;

async function fetchSupabaseUser(authorization: string, cacheOrigin: string): Promise<SupabaseUserPayload | null> {
  const cacheStorage = typeof caches !== "undefined" ? caches as CacheStorage & { default?: Cache } : null;
  const cache = cacheStorage?.default;
  let cacheKey: Request | null = null;
  if (cache) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(authorization));
      const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      cacheKey = new Request(`${cacheOrigin}/__connecttrail/auth-user/${hex}`);
      const hit = await cache.match(cacheKey);
      if (hit) return await hit.json() as SupabaseUserPayload;
    } catch { /* önbellek hatasında Supabase'e gidilir */ }
  }
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`,{headers:{authorization,apikey:SUPABASE_PUBLISHABLE_KEY},signal:AbortSignal.timeout(12000)});
  if (!response.ok) return null;
  const user = await response.json() as SupabaseUserPayload;
  if (cache && cacheKey) {
    try {
      await cache.put(cacheKey, new Response(JSON.stringify(user), {
        headers: { "content-type": "application/json", "cache-control": `public, max-age=${USER_CACHE_TTL_SECONDS}` },
      }));
    } catch { /* önbellek yazılamazsa istek tamamlanır */ }
  }
  return user;
}

function safeSameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try { return origin === new URL(request.url).origin; } catch { return false; }
}

export async function getAuthenticatedIdentity(request: Request): Promise<AuthenticatedIdentity> {
  let authorization=request.headers.get('authorization')||'';
  if(!authorization){
    const cookieToken=readCookie(request,ACCESS_COOKIE);
    if(cookieToken){
      // Cookie auth is accepted for all methods only when the request carries
      // our non-simple client header (blocks cross-site form POSTs) or is same-origin.
      const csrfSafe=request.headers.get('x-connecttrail-request')==='1';
      if(!['GET','HEAD'].includes(request.method)&&!csrfSafe&&!safeSameOrigin(request)){
        throw new IdentityError('Geçersiz istek.',403);
      }
      authorization=`Bearer ${cookieToken}`;
    }
  }
  if(!authorization.startsWith('Bearer '))throw new IdentityError('Lütfen ConnectTrail hesabınıza giriş yapın.');
  let cacheOrigin="";
  try{cacheOrigin=new URL(request.url).origin}catch{/* göreli istekte önbelleksiz devam */}
  const user=await fetchSupabaseUser(authorization,cacheOrigin);
  if(!user)throw new IdentityError('Oturum doğrulanamadı. Yeniden giriş yapın.');
  if(!user.id||!user.email)throw new IdentityError('Doğrulanmış hesap gerekli.',403);
  const metadata=user.user_metadata||{};
  const gender=metadata.gender==="female"||metadata.gender==="male"?metadata.gender:"";
  return {
    id:user.id,
    email:user.email.trim().toLowerCase(),
    phone:user.phone_confirmed_at?user.phone||'':'',
    authorization,
    gender,
    fullName:typeof metadata.full_name==="string"?metadata.full_name.trim():"",
    accountType:metadata.account_type==="club"?"club":"participant",
    clubName:typeof metadata.club_name==="string"?metadata.club_name.trim():"",
  };
}

export async function getVerifiedPhoneFor(userId: string) {
  try {
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return "";
    const row = await env.DB.prepare("SELECT phone FROM phone_verifications WHERE user_id=? AND status='verified'").bind(userId).first<{phone:string|null}>();
    return row?.phone || "";
  } catch {
    return "";
  }
}

export async function invalidateAuthenticatedIdentityCache(authorization: string, origin: string) {
  const cacheStorage = typeof caches !== "undefined" ? caches as CacheStorage & { default?: Cache } : null;
  const cache = cacheStorage?.default;
  if (!cache || !origin) return;
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(authorization));
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    await cache.delete(new Request(`${origin}/__connecttrail/auth-user/${hex}`));
  } catch { /* önbellek silinemediyse kısa TTL sonunda düşer */ }
}

export async function getAccountApprovalStatus(identity: AuthenticatedIdentity): Promise<"pending"|"approved"|"rejected"|null> {
  const approvalResponse=await fetch(`${SUPABASE_URL}/rest/v1/account_approvals?select=status&user_id=eq.${encodeURIComponent(identity.id)}&limit=1`,{headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:identity.authorization},signal:AbortSignal.timeout(12000)});
  if(approvalResponse.ok){
    const approvals=await approvalResponse.json() as Array<{status?:unknown}>;
    const status=Array.isArray(approvals)?approvals[0]?.status:undefined;
    return status==="pending"||status==="approved"||status==="rejected"?status:null;
  }
  if(approvalResponse.status===400||approvalResponse.status===404)return null;
  throw new IdentityError('Hesap onay durumu doğrulanamadı.',503);
}

export function publicUserFromIdentity(identity: AuthenticatedIdentity): PublicUser {
  return publicUserFromSupabaseUser({
    id: identity.id,
    email: identity.email,
    user_metadata: {
      full_name: identity.fullName || undefined,
      account_type: identity.accountType,
      club_name: identity.clubName || undefined,
      gender: identity.gender,
    },
  })!;
}

export async function getIdentity(request:Request){
 const identity=await getAuthenticatedIdentity(request);
 const approvalStatus=await getAccountApprovalStatus(identity);
 if(approvalStatus==='rejected')throw new IdentityError('Hesabınız yönetici tarafından reddedildi.',403);
 const phone=identity.phone||await getVerifiedPhoneFor(identity.id);
 if(approvalStatus!=='approved'&&!phone)throw new IdentityError('Telefon doğrulaması veya yönetici onayı gerekiyor.',403);
 return {...identity,phone};
}
export function identityFailure(error:unknown){return Response.json({error:error instanceof IdentityError?error.message:'Servise şu anda ulaşılamıyor.'},{status:error instanceof IdentityError?error.status:503,headers:{'cache-control':'no-store'}})}
