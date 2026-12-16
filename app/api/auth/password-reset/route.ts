import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "../../../supabase-auth";

export async function POST(request:Request){
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const email=String(body.email||"").trim();
  if(!email)return Response.json({message:"E-posta adresinizi yazın."},{status:400});
  const requestOrigin=new URL(request.url).origin;
  const requestedRedirect=String(body.redirectTo||"");
  const redirectTo=requestedRedirect.startsWith(`${requestOrigin}/`)?requestedRedirect:`${requestOrigin}/`;
  try{
    const response=await fetch(`${SUPABASE_URL}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,{
      method:"POST",
      headers:{"content-type":"application/json",apikey:SUPABASE_PUBLISHABLE_KEY},
      body:JSON.stringify({email}),
    });
    const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
    if(!response.ok)return Response.json({message:String(payload.msg||payload.message||payload.error_description||"Yenileme bağlantısı gönderilemedi.")},{status:response.status});
    return Response.json({ok:true});
  }catch{
    return Response.json({message:"Supabase şifre yenileme servisine ulaşılamadı. Lütfen tekrar deneyin."},{status:502});
  }
}
