export type SupabaseSession = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  token_type?: string;
  user?: { id?: string; email?: string; user_metadata?: { full_name?: string; account_type?: "participant"|"club"; club_name?: string; gender?: "female"|"male"|string } };
};
export type ConnectTrailAccountType = "participant" | "club";
export type ConnectTrailSignup = {fullName:string;email:string;password:string;phone?:string;accountType:ConnectTrailAccountType;clubName?:string};

export const SUPABASE_URL = "https://xkddoyjoumfocphuoiqx.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_agpMHutJNkkaoqLHerKUVQ_EbTriAXq";
export const SUPABASE_SESSION_KEY = "connecttrail-supabase-session";

async function requestWithTimeout(request:typeof fetch,url:string,init:RequestInit,timeoutMs=10000){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{return await request(url,{...init,signal:controller.signal})}finally{clearTimeout(timer)}
}

export function normalizeSupabaseSession(session:SupabaseSession):SupabaseSession{
  if(session.expires_at||!session.expires_in)return session;
  return {...session,expires_at:Math.floor(Date.now()/1000)+session.expires_in};
}

export function mergeRefreshedSession(previous:SupabaseSession,refreshed:SupabaseSession):SupabaseSession{
  if(!refreshed.access_token||!refreshed.refresh_token)throw new Error("Oturum yenileme yanıtı eksik. Yeniden denenecek.");
  return normalizeSupabaseSession({...previous,...refreshed,expires_at:refreshed.expires_at,user:refreshed.user||previous.user});
}

function authErrorWithStatus(message:string,status:number):Error{
  const error=new Error(message) as Error&{status?:number};
  error.status=status;
  return error;
}

export function isInvalidSessionError(error:unknown):boolean{
  const status=(error as {status?:unknown}|null)?.status;
  return status===400||status===401||status===403;
}

export function supabaseAuthError(payload:Record<string,unknown>,status:number,operation:"login"|"signup"|"reset"|"password-update"|"session"="login"):Error{
  const raw=String(payload?.msg||payload?.message||payload?.error_description||payload?.error||"").toLowerCase();
  let message="";
  if(raw.includes("invalid login credentials"))message="E-posta veya şifre hatalı.";
  else if(raw.includes("email not confirmed"))message="E-posta adresiniz henüz doğrulanmamış.";
  else if(raw.includes("error sending confirmation email")||raw.includes("error sending recovery email")||raw.includes("error sending magic link")){
    message="Doğrulama e-postası gönderilemedi. Supabase projesinin e-posta (SMTP) ayarları yapılandırılmamış veya gönderim sınırına ulaşıldı. Supabase Dashboard → Authentication → SMTP/Emails ayarlarını kontrol edin; birkaç dakika sonra tekrar deneyin.";
  }else if(raw.includes("user already registered")||raw.includes("already been registered")){
    message="Bu e-posta adresiyle zaten bir hesap var. Giriş yapmayı veya şifrenizi sıfırlamayı deneyin.";
  }else if(status===429||raw.includes("rate limit")){
    if(operation==="signup")message="Doğrulama e-postası şu anda Supabase'in saatlik gönderim sınırına takıldı. Lütfen bir saat içinde tekrar denemeyin. Bu sınırın kalıcı çözümü, ConnectTrail için özel SMTP e-posta gönderiminin etkinleştirilmesidir.";
    else if(operation==="password-update")message="Şifre değişikliği şu anda tamamlanamadı. Lütfen bir dakika sonra yeniden deneyin.";
    else if(operation==="reset")message="Şifre yenileme e-postası kısa süre önce istendi. Lütfen bir dakika sonra yeniden deneyin.";
    else if(operation==="session")message="Oturum şu anda yenilenemedi. Lütfen kısa süre sonra yeniden deneyin.";
    else message="Giriş servisi kısa süreliğine meşgul. Lütfen bir dakika sonra yeniden deneyin.";
  }else message=String(payload?.msg||payload?.message||payload?.error_description||"Giriş yapılamadı. Lütfen yeniden deneyin.");
  return authErrorWithStatus(message,status);
}

export async function supabaseSignInWithPassword(email:string,password:string,request:typeof fetch=fetch):Promise<SupabaseSession>{
  try{
    const response=await request(`${SUPABASE_URL}/auth/v1/token?grant_type=password`,{
      method:"POST",
      headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY},
      body:JSON.stringify({email:email.trim(),password}),
    });
    const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
    if(!response.ok)throw supabaseAuthError(payload,response.status);
    return normalizeSupabaseSession(payload as SupabaseSession);
  }catch(error){
    if(error instanceof TypeError)throw new Error("Supabase'e bağlanılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.");
    throw error;
  }
}

export type AccountApprovalStatus = "pending" | "approved" | "rejected" | null;

export async function supabaseSignUp(input:ConnectTrailSignup,redirectTo:string,request:typeof fetch=fetch):Promise<SupabaseSession|null>{
  try{
    const signupUrl=new URL(`${SUPABASE_URL}/auth/v1/signup`);
    if(redirectTo)signupUrl.searchParams.set("redirect_to",redirectTo);
    const response=await request(signupUrl.href,{
      method:"POST",headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY},
      body:JSON.stringify({
        email:input.email.trim(),
        password:input.password,
        data:{
          full_name:input.fullName.trim(),
          account_type:input.accountType,
          ...(input.phone?.trim()?{phone:input.phone.trim()}:{}),
          ...(input.accountType==="club"?{club_name:input.clubName?.trim()||""}:{}),
        },
      }),
    });
    const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
    if(!response.ok)throw supabaseAuthError(payload,response.status,"signup");
    if(typeof payload.access_token==="string"&&payload.access_token)return normalizeSupabaseSession(payload as SupabaseSession);
    return null;
  }catch(error){
    if(error instanceof TypeError)throw new Error("Hesap oluşturma servisine bağlanılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.");
    throw error;
  }
}

export async function supabaseLoadApprovalStatus(session:SupabaseSession,request:typeof fetch=fetch):Promise<AccountApprovalStatus>{
  const userId=session.user?.id;
  if(!userId)throw new Error("Hesap bilgisi alınamadı.");
  const response=await requestWithTimeout(request,`${SUPABASE_URL}/rest/v1/account_approvals?select=status&user_id=eq.${encodeURIComponent(userId)}&limit=1`,{
    method:"GET",
    headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${session.access_token}`},
  });
  if(!response.ok){
    if(response.status===400||response.status===404)return null;
    throw new Error("Hesap onay durumu okunamadı.");
  }
  const rows=await response.json().catch(()=>[]) as Array<{status?:unknown}>;
  const status=Array.isArray(rows)?rows[0]?.status:undefined;
  return status==="approved"||status==="pending"||status==="rejected"?status:null;
}

export async function supabaseLoadUser(session:SupabaseSession,request:typeof fetch=fetch):Promise<SupabaseSession>{
  const response=await requestWithTimeout(request,`${SUPABASE_URL}/auth/v1/user`,{headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${session.access_token}`}});
  const user=await response.json().catch(()=>({})) as SupabaseSession["user"];
  if(!response.ok)throw supabaseAuthError(user as Record<string,unknown>,response.status,"session");
  return {...session,user};
}

async function supabaseData(session:SupabaseSession,path:string,init:RequestInit,request:typeof fetch){
  const response=await requestWithTimeout(request,`${SUPABASE_URL}/rest/v1/${path}`,{...init,headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${session.access_token}`,"content-type":"application/json",prefer:"return=representation",...(init.headers||{})}});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok){
    const message=payload&&typeof payload==="object"&&"message" in payload&&typeof payload.message==="string"
      ? payload.message
      : "Hesap bilgileri kaydedilemedi.";
    throw new Error(message);
  }
  return payload;
}

export type SupabaseAccountProfile={id:string;full_name?:string|null;phone?:string|null;avatar_url?:string|null};

export async function supabaseLoadAccountProfile(accessToken:string,userId:string,request:typeof fetch=fetch):Promise<SupabaseAccountProfile|null>{
  const rows=await supabaseData({access_token:accessToken},`profiles?select=id,full_name,phone,avatar_url&id=eq.${encodeURIComponent(userId)}&limit=1`,{method:"GET"},request) as SupabaseAccountProfile[];
  return Array.isArray(rows)?rows[0]||null:null;
}

export async function supabaseSaveAccountProfile(accessToken:string,profile:SupabaseAccountProfile,request:typeof fetch=fetch):Promise<SupabaseAccountProfile>{
  const rows=await supabaseData({access_token:accessToken},"profiles?on_conflict=id",{method:"POST",headers:{prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify(profile)},request) as SupabaseAccountProfile[];
  if(!Array.isArray(rows)||!rows[0])throw new Error("Profil sunucuya kaydedilemedi.");
  return rows[0];
}

export async function supabaseUpdateUserMetadata(accessToken:string,data:Record<string,unknown>,request:typeof fetch=fetch):Promise<void>{
  const response=await requestWithTimeout(request,`${SUPABASE_URL}/auth/v1/user`,{method:"PUT",headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${accessToken}`},body:JSON.stringify({data})});
  const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok)throw supabaseAuthError(payload,response.status,"session");
}

export async function supabaseCompleteOnboarding(session:SupabaseSession,request:typeof fetch=fetch):Promise<ConnectTrailAccountType>{
  const user=(await supabaseLoadUser(session,request)).user;
  const userId=user?.id;const metadata=user?.user_metadata||{};const accountType=metadata.account_type==="club"?"club":"participant";
  if(!userId)throw new Error("Hesap bilgisi alınamadı.");
  const metadataName=String(metadata.full_name||"").trim();
  const existingProfiles=await supabaseData(session,`profiles?select=id,full_name&id=eq.${encodeURIComponent(userId)}&limit=1`,{method:"GET"},request) as {id:string;full_name?:string|null}[];
  const existingProfile=Array.isArray(existingProfiles)?existingProfiles[0]:undefined;
  if(!existingProfile||(!String(existingProfile.full_name||"").trim()&&metadataName)){
    await supabaseData(session,"profiles?on_conflict=id",{method:"POST",headers:{prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify({id:userId,full_name:metadataName})},request);
  }
  if(accountType!=="club")return accountType;
  const clubName=String(metadata.club_name||"").trim();
  if(clubName.length<2)throw new Error("Kulüp adı bulunamadı. Lütfen kayıt işlemini yeniden başlatın.");
  const existing=await supabaseData(session,`clubs?select=id&created_by=eq.${encodeURIComponent(userId)}&limit=1`,{method:"GET"},request) as {id:string}[];
  const club=existing[0]||((await supabaseData(session,"clubs",{method:"POST",body:JSON.stringify({name:clubName,created_by:userId,email:user.email||null})},request)) as {id:string}[])[0];
  if(!club?.id)throw new Error("Kulüp oluşturulamadı.");
  await supabaseData(session,"club_members?on_conflict=club_id,user_id",{method:"POST",headers:{prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify({club_id:club.id,user_id:userId,member_role:"admin",membership_status:"approved",display_name:String(existingProfile?.full_name||metadataName||"")})},request);
  return accountType;
}

export async function supabaseValidateSession(session:SupabaseSession,request:typeof fetch=fetch):Promise<boolean>{
  if(!session?.access_token)return false;
  const response=await requestWithTimeout(request,`${SUPABASE_URL}/auth/v1/user`,{headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${session.access_token}`}});
  if(response.status===401||response.status===403)return false;
  if(!response.ok)throw new Error("Oturum servisine geçici olarak ulaşılamıyor.");
  return true;
}

export async function supabaseRefreshSession(refreshToken:string,request:typeof fetch=fetch):Promise<SupabaseSession>{
  const response=await requestWithTimeout(request,`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,{
    method:"POST",
    headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY},
    body:JSON.stringify({refresh_token:refreshToken}),
  });
  const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok)throw supabaseAuthError(payload,response.status,"session");
  return normalizeSupabaseSession(payload as SupabaseSession);
}

export async function supabaseRevokeSession(accessToken:string,request:typeof fetch=fetch):Promise<void>{
  try{
    await request(`${SUPABASE_URL}/auth/v1/logout`,{
      method:"POST",
      headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${accessToken}`},
    });
  }catch{/* Yerel oturum her durumda kapatılır. */}
}

export async function supabaseRequestPasswordReset(email:string,redirectTo:string,request:typeof fetch=fetch):Promise<void>{
  try{
    const response=await request("/api/auth/password-reset",{
      method:"POST",
      headers:{"content-type":"application/json"},
      body:JSON.stringify({email:email.trim(),redirectTo}),
    });
    const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
    if(!response.ok)throw supabaseAuthError(payload,response.status,"reset");
  }catch(error){
    if(error instanceof TypeError)throw new Error("Şifre yenileme servisine bağlanılamadı. Lütfen yeniden deneyin.");
    throw error;
  }
}

export function supabaseRecoverySessionFromUrl(url:string):SupabaseSession|null{
  const parsed=new URL(url);
  const hash=new URLSearchParams(parsed.hash.replace(/^#/,""));
  if(!hash.get("access_token"))return null;
  return normalizeSupabaseSession({
    access_token:hash.get("access_token")!,
    refresh_token:hash.get("refresh_token")||undefined,
    expires_in:Number(hash.get("expires_in"))||undefined,
    token_type:hash.get("token_type")||undefined,
  });
}

export async function supabaseUpdatePassword(accessToken:string,password:string,request:typeof fetch=fetch):Promise<void>{
  const response=await request(`${SUPABASE_URL}/auth/v1/user`,{
    method:"PUT",
    headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${accessToken}`},
    body:JSON.stringify({password}),
  });
  const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok)throw supabaseAuthError(payload,response.status,"password-update");
}
