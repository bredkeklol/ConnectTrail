import assert from "node:assert/strict";
import test from "node:test";

import {
  isInvalidSessionError,
  mergeRefreshedSession,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
  supabaseRefreshSession,
  supabaseRecoverySessionFromUrl,
  supabaseRequestPasswordReset,
  supabaseRevokeSession,
  supabaseSignInWithPassword,
  supabaseSignUp,
  supabaseLoadApprovalStatus,
  supabaseLoadAccountProfile,
  supabaseSaveAccountProfile,
  supabaseUpdatePassword,
  supabaseValidateSession,
} from "../app/supabase-auth.ts";

test("participant profile reads and upserts the authenticated Supabase profile row",async()=>{
  const calls=[];
  const request=async(url,init)=>{calls.push({url,init});return Response.json([{id:"user-1",full_name:"Kayhan Kopar",phone:"+90 555 123 4567",avatar_url:"/api/member-profile/photo?userId=user-1"}])};
  const profile=await supabaseLoadAccountProfile("user-access","user-1",request);
  assert.equal(profile.avatar_url,"/api/member-profile/photo?userId=user-1");
  const updated=await supabaseSaveAccountProfile("user-access",{id:"user-1",full_name:"Kayhan Kopar",phone:"+90 555 123 4567",avatar_url:profile.avatar_url},request);
  assert.equal(updated.id,"user-1");
  assert.match(calls[0].url,/profiles\?select=id,full_name,phone,avatar_url&id=eq\.user-1/);
  assert.equal(calls[0].init.headers.authorization,"Bearer user-access");
  assert.match(calls[1].url,/profiles\?on_conflict=id$/);
  assert.equal(calls[1].init.headers.prefer,"resolution=merge-duplicates,return=representation");
});

test("successful password login uses Supabase Auth and returns a renewable session",async()=>{
  let captured;
  const before=Math.floor(Date.now()/1000);
  const request=async(url,init)=>{
    captured={url,init};
    return Response.json({access_token:"access",refresh_token:"refresh",expires_in:3600,user:{email:"user@example.com"}});
  };

  const session=await supabaseSignInWithPassword("  user@example.com  ","secret",request);

  assert.equal(captured.url,`${SUPABASE_URL}/auth/v1/token?grant_type=password`);
  assert.equal(captured.init.method,"POST");
  assert.equal(captured.init.headers.apikey,SUPABASE_PUBLISHABLE_KEY);
  assert.deepEqual(JSON.parse(captured.init.body),{email:"user@example.com",password:"secret"});
  assert.equal(session.user.email,"user@example.com");
  assert.ok(session.expires_at>=before+3599);
});

test("invalid credentials are shown with a clear Turkish message",async()=>{
  const request=async()=>Response.json({error_code:"invalid_credentials",msg:"Invalid login credentials"},{status:400});
  await assert.rejects(()=>supabaseSignInWithPassword("user@example.com","wrong",request),/E-posta veya şifre hatalı\./);
});

test("unconfirmed email and network failures have distinct messages",async()=>{
  const unconfirmed=async()=>Response.json({msg:"Email not confirmed"},{status:400});
  await assert.rejects(()=>supabaseSignInWithPassword("user@example.com","secret",unconfirmed),/henüz doğrulanmamış/);
  const offline=async()=>{throw new TypeError("fetch failed")};
  await assert.rejects(()=>supabaseSignInWithPassword("user@example.com","secret",offline),/Supabase'e bağlanılamadı/);
});

test("saved session validation sends the bearer token",async()=>{
  let captured;
  const request=async(url,init)=>{captured={url,init};return new Response(null,{status:200})};
  assert.equal(await supabaseValidateSession({access_token:"access"},request),true);
  assert.equal(captured.url,`${SUPABASE_URL}/auth/v1/user`);
  assert.equal(captured.init.headers.authorization,"Bearer access");
});

test("temporary auth outage does not mark a saved session invalid",async()=>{
  await assert.rejects(()=>supabaseValidateSession({access_token:"access"},async()=>new Response(null,{status:503})),/geçici/);
  assert.equal(await supabaseValidateSession({access_token:"expired"},async()=>new Response(null,{status:401})),false);
});

test("refresh and logout use the Supabase session endpoints",async()=>{
  const calls=[];
  const request=async(url,init)=>{
    calls.push({url,init});
    return url.endsWith("/logout")?new Response(null,{status:204}):Response.json({access_token:"new-access",refresh_token:"new-refresh",expires_in:3600});
  };
  const refreshed=await supabaseRefreshSession("old-refresh",request);
  await supabaseRevokeSession(refreshed.access_token,request);
  assert.deepEqual(JSON.parse(calls[0].init.body),{refresh_token:"old-refresh"});
  assert.equal(calls[1].url,`${SUPABASE_URL}/auth/v1/logout`);
  assert.equal(calls[1].init.headers.authorization,"Bearer new-access");
});

test("expired refresh token is classified as an invalid session while transient outages are retryable",async()=>{
  const expired=async()=>Response.json({error:"invalid_grant",error_description:"Invalid Refresh Token"},{status:400});
  await assert.rejects(
    ()=>supabaseRefreshSession("expired-refresh",expired),
    error=>{
      assert.equal(isInvalidSessionError(error),true);
      return true;
    }
  );
  const outage=async()=>new Response(null,{status:503});
  await assert.rejects(
    ()=>supabaseRefreshSession("refresh",outage),
    error=>{
      assert.equal(isInvalidSessionError(error),false);
      return true;
    }
  );
});

test("token rotation keeps account identity and local walk storage namespace",async()=>{
  const previous={access_token:"old-access",refresh_token:"old-refresh",expires_at:100,user:{id:"walker-42",email:"walker@example.com"}};
  const refreshed=mergeRefreshedSession(previous,{access_token:"new-access",refresh_token:"new-refresh",expires_in:3600});
  assert.equal(refreshed.user.id,"walker-42");
  assert.equal(refreshed.refresh_token,"new-refresh");
  assert.ok(refreshed.expires_at>Math.floor(Date.now()/1000));
  assert.throws(()=>mergeRefreshedSession(previous,{access_token:"incomplete"}),/eksik/);
});

test("password recovery sends the registered email and live redirect URL",async()=>{
  let captured;
  const request=async(url,init)=>{captured={url,init};return Response.json({})};
  await supabaseRequestPasswordReset(" user@example.com ","https://connecttrail.example/",request);
  assert.equal(captured.url,"/api/auth/password-reset");
  assert.deepEqual(JSON.parse(captured.init.body),{email:"user@example.com",redirectTo:"https://connecttrail.example/"});
});

test("recovery link is parsed and password update uses its access token",async()=>{
  const session=supabaseRecoverySessionFromUrl("https://connecttrail.example/#access_token=recovery-access&refresh_token=recovery-refresh&type=recovery&expires_in=3600");
  assert.equal(session.access_token,"recovery-access");
  let captured;
  const request=async(url,init)=>{captured={url,init};return Response.json({})};
  await supabaseUpdatePassword(session.access_token,"new-password",request);
  assert.equal(captured.url,`${SUPABASE_URL}/auth/v1/user`);
  assert.equal(captured.init.headers.authorization,"Bearer recovery-access");
  assert.deepEqual(JSON.parse(captured.init.body),{password:"new-password"});
});

test("password update rate limits are not described as login attempts",async()=>{
  const limited=async()=>Response.json({message:"Rate limit exceeded"},{status:429});
  await assert.rejects(()=>supabaseUpdatePassword("access","new-password",limited),error=>{
    assert.match(error.message,/Şifre değişikliği/);
    assert.doesNotMatch(error.message,/giriş denemesi/i);
    return true;
  });
});

test("signup explains confirmation email delivery failures in Turkish",async()=>{
  const request=async()=>Response.json({msg:"Error sending confirmation email"},{status:500});
  await assert.rejects(
    ()=>supabaseSignUp({fullName:"Test Kişi",email:"test@example.com",password:"password123",accountType:"club",clubName:"Test Kulübü"},"http://localhost:5173/",request),
    error=>{
      assert.match(error.message,/Doğrulama e-postası gönderilemedi/);
      assert.match(error.message,/SMTP/);
      return true;
    },
  );
});

test("signup returns null when Supabase requires email confirmation",async()=>{
  let captured;
  const request=async(url,init)=>{captured={url,init};return Response.json({id:"pending-user",email:"test@example.com"})};
  const session=await supabaseSignUp({fullName:"Test Kişi",email:"test@example.com",password:"password123",accountType:"club",clubName:"Test Kulübü"},"http://localhost:5173/",request);
  assert.equal(session,null);
  assert.match(captured.url,/redirect_to=http%3A%2F%2Flocalhost%3A5173%2F/);
  const body=JSON.parse(captured.init.body);
  assert.equal(body.options,undefined);
  assert.deepEqual(body.data,{full_name:"Test Kişi",account_type:"club",club_name:"Test Kulübü"});
});

test("signup stores the phone number in user metadata",async()=>{
  let captured;
  const request=async(url,init)=>{captured={url,init};return Response.json({access_token:"signup-access",refresh_token:"signup-refresh",expires_in:3600,user:{id:"user-1",email:"test@example.com"}})};
  await supabaseSignUp({fullName:"Test Kişi",email:"test@example.com",password:"password123",phone:"+905321234567",accountType:"participant"},"http://localhost:5173/",request);
  assert.equal(JSON.parse(captured.init.body).data.phone,"+905321234567");
});

test("signup returns the immediate session so the approval gate can handle it",async()=>{
  const request=async()=>Response.json({access_token:"signup-access",refresh_token:"signup-refresh",expires_in:3600,user:{id:"user-1",email:"test@example.com",user_metadata:{account_type:"club",club_name:"Test Kulübü"}}});
  const session=await supabaseSignUp({fullName:"Test Kişi",email:"test@example.com",password:"password123",accountType:"club",clubName:"Test Kulübü"},"http://localhost:5173/",request);
  assert.equal(session.access_token,"signup-access");
  assert.equal(session.user.user_metadata.account_type,"club");
});

test("approval status is read for the signed-in account",async()=>{
  let captured;
  const request=async(url,init)=>{captured={url,init};return Response.json([{status:"pending"}])};
  const status=await supabaseLoadApprovalStatus({access_token:"access",user:{id:"user-1"}},request);
  assert.equal(status,"pending");
  assert.match(captured.url,/account_approvals\?select=status&user_id=eq\.user-1/);
  assert.equal(captured.init.headers.authorization,"Bearer access");
});
