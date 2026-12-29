import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "../../../supabase-auth";
import { allowRequestShared, clientIp } from "../../../rate-limit";

export async function POST(request:Request){
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const email=String(body.email||"").trim();
  if(!email)return Response.json({message:"E-posta adresinizi yazın."},{status:400});
  const { env } = await import("cloudflare:workers");
  if (!(await allowRequestShared(env.DB, `password-reset-ip:${clientIp(request)}`, 10, 10 * 60_000))) return Response.json({ message: "Çok fazla şifre yenileme isteği gönderildi. Lütfen bir süre sonra tekrar deneyin." }, { status: 429, headers: { "cache-control": "no-store" } });
  const requestOrigin=new URL(request.url).origin;
  const requestedRedirect=String(body.redirectTo||"");
  const redirectTo=requestedRedirect.startsWith(`${requestOrigin}/`)?requestedRedirect:`${requestOrigin}/`;
  try{
    const response=await fetch(`${SUPABASE_URL}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,{
      method:"POST",
      headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY},
      body:JSON.stringify({email}),
    });
    await response.json().catch(()=>null);
    if(!response.ok){const status=response.status===429?429:response.status>=500?503:400;return Response.json({message:status===429?"Şifre yenileme isteği kısa süre önce yapıldı. Lütfen bir dakika sonra yeniden deneyin.":"İşlem tamamlanamadı. Bilgilerinizi kontrol edip yeniden deneyin."},{status,headers:{"cache-control":"no-store"}});}
    return Response.json({ok:true});
  }catch{
    return Response.json({message:"Supabase şifre yenileme servisine ulaşılamadı. Lütfen tekrar deneyin."},{status:502});
  }
}
