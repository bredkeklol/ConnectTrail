const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');

function setupPhoneLogin({serviceKey='service-key',signupConflict=false,loginInvalid=false}={}){
  const sqlite=new DatabaseSync(':memory:');
  for(const file of fs.readdirSync('drizzle').filter(file=>/^\d{4}_.*\.sql$/.test(file)).sort())sqlite.exec(fs.readFileSync(`drizzle/${file}`,'utf8'));
  const db={prepare(sql){let args=[];const stmt=sqlite.prepare(sql);return{sql,bind(...a){args=a;return this},async first(){return stmt.get(...args)||null},async all(){return{results:stmt.all(...args)}},async run(){return stmt.run(...args)}}},async batch(statements){for(const statement of statements)await statement.run()}};
  const requests=[];
  const env={DB:db,NETGSM_REFRESH_TOKEN:'api-key-1',NETGSM_SENDER:'CONNECTTRAIL',...(serviceKey?{SUPABASE_SERVICE_ROLE_KEY:serviceKey}:{})};
  const cache={};
  const requestMock=async(url,init)=>{
    requests.push({url:String(url),init,body:init?.body?JSON.parse(String(init.body)):null});
    const target=String(url);
    if(target.includes('/auth/v3/token/refresh'))return Response.json({access_token:'access-1',refresh_token:'refresh-1',expires_in:86400,scope:'sms'});
    if(target.includes('/sms/v3/send/otp'))return Response.json({jobId:'job-1'},{status:202});
    if(target.endsWith('/auth/v1/admin/users'))return signupConflict?Response.json({msg:'User already registered'},{status:422}):Response.json({id:'user-1',email:String(init?.body?JSON.parse(String(init.body)).email:''),user_metadata:{}});
    if(target.includes('/auth/v1/signup'))return signupConflict?Response.json({msg:'User already registered'},{status:422}):Response.json({access_token:'signup-access',refresh_token:'signup-refresh',expires_in:3600,user:{id:'user-1',email:String(init.body?JSON.parse(String(init.body)).email:'')}});
    if(target.includes('/auth/v1/admin/users/'))return Response.json({id:'user-1',email:'user@example.com'});
    if(target.includes('/auth/v1/token?grant_type=password'))return loginInvalid?Response.json({error_code:'invalid_credentials',msg:'Invalid login credentials'},{status:400}):Response.json({access_token:'login-access',refresh_token:'login-refresh',expires_in:3600,user:{id:'user-1',email:'phone'}});
    if(target.includes('/auth/v1/admin/generate_link'))return Response.json({properties:{hashed_token:'hash-1'}});
    if(target.includes('/auth/v1/verify'))return Response.json({access_token:'login-access',refresh_token:'login-refresh',expires_in:3600,user:{id:'user-1',email:'user@example.com'}});
    if(target.includes('/rest/v1/profiles'))return Response.json([]);
    return new Response('unexpected',{status:500});
  };
  function load(file){
    if(cache[file])return cache[file];
    const module={exports:{}};
    const requireMock=name=>{
      if(name==='cloudflare:workers')return{env};
      if(name.endsWith('phone-store'))return load('app/phone-store.ts');
      if(name.endsWith('netgsm'))return load('app/netgsm.ts');
      if(name.endsWith('rate-limit'))return load('app/rate-limit.ts');
      if(name.endsWith('phone-verification'))return load('app/phone-verification.ts');
      if(name.endsWith('auth-cookies'))return load('app/auth-cookies.ts');
      if(name.endsWith('supabase-admin'))return load('app/supabase-admin.ts');
      if(name.endsWith('supabase-auth'))return load('app/supabase-auth.ts');
      throw new Error(name);
    };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
      module,exports:module.exports,require:requireMock,Response,Request,URL,Headers,AbortSignal,crypto:require('node:crypto').webcrypto,console,process,TextEncoder,Uint8Array,Uint32Array,fetch:requestMock,Date,Math,JSON,Array,String,Number,Object,Promise,Set,
    });
    cache[file]=module.exports;
    return cache[file];
  }
  sqlite.prepare("INSERT INTO phone_verifications (user_id,phone,status,attempts,last_sent_at,verified_at,updated_at) VALUES (?,?, 'verified',0,0,?,?)").run('user-1','+905321234567',Date.now(),Date.now());
  return{
    send:load('app/api/auth/phone-login/send/route.ts'),
    verify:load('app/api/auth/phone-login/verify/route.ts'),
    register:load('app/api/auth/phone/register/route.ts'),
    registerSend:load('app/api/auth/phone/register/send/route.ts'),
    login:load('app/api/auth/phone/login/route.ts'),
    sqlite,requests,env,
    otpCode:()=>{
      const call=requests.filter(call=>call.url.includes('/sms/v3/send/otp')).at(-1);
      return call?.body?.text?.match(/\b(\d{6})\b/)?.[1];
    },
  };
}

const request=(path,body)=>new Request(`https://app.example${path}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});

test('forgot-password phone code sends Netgsm OTP and verifies into a Supabase session',async()=>{
  const s=setupPhoneLogin();
  const sent=await s.send.POST(request('/api/auth/phone-login/send',{phone:'0532 123 45 67'}));
  assert.equal(sent.status,200,await sent.clone().text());
  const sentBody=await sent.json();
  assert.equal(sentBody.phone,'+905321234567');
  const code=s.otpCode();
  assert.ok(code);
  const otpCall=s.requests.find(call=>call.url.includes('/sms/v3/send/otp'));
  assert.equal(otpCall.body.recipient,'+905321234567');

  const cooldown=await s.send.POST(request('/api/auth/phone-login/send',{phone:'0532 123 45 67'}));
  assert.equal(cooldown.status,429);

  const wrong=await s.verify.POST(request('/api/auth/phone-login/verify',{phone:'0532 123 45 67',code:'000000'}));
  assert.equal(wrong.status,400);
  assert.match((await wrong.json()).error,/Kod hatalı/);

  const verified=await s.verify.POST(request('/api/auth/phone-login/verify',{phone:'0532 123 45 67',code}));
  assert.equal(verified.status,200,await verified.clone().text());
  const verifiedBody=await verified.json();
  assert.equal(verifiedBody.verified,true);
  assert.equal(verifiedBody.session,undefined);
  assert.match(verified.headers.get('set-cookie')||'',/ct_session=/);
  assert.match(verified.headers.get('set-cookie')||'',/ct_refresh=/);

  const linkCall=s.requests.find(call=>call.url.includes('/auth/v1/admin/generate_link'));
  assert.equal(linkCall.init.headers.apikey,'service-key');
  assert.deepEqual(linkCall.body,{type:'magiclink',email:'user@example.com',redirect_to:'https://app.example/'});
  const verifyCall=s.requests.find(call=>call.url.includes('/auth/v1/verify'));
  assert.deepEqual(verifyCall.body,{type:'magiclink',token_hash:'hash-1'});

  const phoneRow=s.sqlite.prepare("SELECT status,phone FROM phone_verifications WHERE user_id='user-1'").get();
  assert.equal(phoneRow.status,'verified');
  assert.equal(phoneRow.phone,'+905321234567');
  assert.equal(s.sqlite.prepare("SELECT count(*) AS count FROM phone_login_codes WHERE phone='+905321234567'").get().count,0);

  const reused=await s.verify.POST(request('/api/auth/phone-login/verify',{phone:'0532 123 45 67',code}));
  assert.equal(reused.status,400);
  assert.match((await reused.json()).error,/Önce doğrulama kodu isteyin/);
});

test('phone login rejects invalid numbers and does not reveal unregistered numbers',async()=>{
  const s=setupPhoneLogin();
  const invalid=await s.send.POST(request('/api/auth/phone-login/send',{phone:'12345'}));
  assert.equal(invalid.status,400);
  const unknown=await s.send.POST(request('/api/auth/phone-login/send',{phone:'+90 555 111 22 33'}));
  const unknownBody=await unknown.json();
  assert.equal(unknown.status,200);
  assert.equal(unknownBody.ok,true);
  assert.equal(unknownBody.phone,'+905551112233');
  assert.equal(s.requests.filter(call=>call.url.includes('/sms/v3/send/otp')).length,0);
  const repeated=await s.send.POST(request('/api/auth/phone-login/send',{phone:'+90 555 111 22 33'}));
  assert.equal(repeated.status,429);
});

test('phone login reports missing service role configuration',async()=>{
  const s=setupPhoneLogin({serviceKey:''});
  const sent=await s.send.POST(request('/api/auth/phone-login/send',{phone:'0532 123 45 67'}));
  assert.equal(sent.status,503);
  assert.match((await sent.json()).error,/SUPABASE_SERVICE_ROLE_KEY/);
  assert.equal(s.requests.length,0);
});

test('new accounts require a verified SMS code before phone account is created',async()=>{
  const s=setupPhoneLogin();
  const form={fullName:'Test Kişi',phone:'0532 765 43 21',password:'password123',accountType:'club',clubName:'Test Kulübü'};
  const noCode=await s.register.POST(request('/api/auth/phone/register',form));
  assert.equal(noCode.status,400);
  assert.match((await noCode.json()).error,/6 haneli doğrulama kodunu girin/);
  assert.equal(s.requests.some(call=>call.url.endsWith('/auth/v1/admin/users')||call.url.includes('/auth/v1/signup')),false);

  const sent=await s.registerSend.POST(request('/api/auth/phone/register/send',{phone:form.phone}));
  assert.equal(sent.status,200,await sent.clone().text());
  assert.equal(s.requests.some(call=>call.url.endsWith('/auth/v1/admin/users')||call.url.includes('/auth/v1/signup')),false);
  const code=s.otpCode();
  assert.ok(code);

  const wrong=await s.register.POST(request('/api/auth/phone/register',{...form,code:'000000'}));
  assert.equal(wrong.status,400);
  assert.match((await wrong.json()).error,/Kod hatalı/);
  assert.equal(s.requests.some(call=>call.url.endsWith('/auth/v1/admin/users')||call.url.includes('/auth/v1/signup')),false);

  const registered=await s.register.POST(request('/api/auth/phone/register',{...form,code}));
  assert.equal(registered.status,200,await registered.clone().text());
  const body=await registered.json();
  assert.equal(body.session,undefined);
  assert.match(registered.headers.get('set-cookie')||'',/ct_session=/);
  assert.match(registered.headers.get('set-cookie')||'',/ct_refresh=/);
  const createCall=s.requests.find(call=>call.url.endsWith('/auth/v1/admin/users'));
  assert.equal(createCall.init.headers.apikey,'service-key');
  assert.equal(createCall.init.headers.authorization,'Bearer service-key');
  assert.equal(createCall.body.email,'905327654321@phone.connecttrail.app');
  assert.equal(createCall.body.password,'password123');
  assert.equal(createCall.body.email_confirm,true);
  assert.deepEqual(createCall.body.user_metadata,{full_name:'Test Kişi',account_type:'club',phone:'+905327654321',club_name:'Test Kulübü'});
  assert.equal(s.requests.some(call=>call.url.includes('/auth/v1/signup')),false);
  const tokenCall=s.requests.find(call=>call.url.includes('/auth/v1/token?grant_type=password'));
  assert.deepEqual(tokenCall.body,{email:'905327654321@phone.connecttrail.app',password:'password123'});
  assert.deepEqual({...s.sqlite.prepare("SELECT phone,status FROM phone_verifications WHERE user_id='user-1'").get()},{phone:'+905327654321',status:'verified'});
  assert.equal(Number(s.sqlite.prepare("SELECT count(*) AS count FROM phone_signup_codes WHERE phone='+905327654321'").get().count),0);

  const knownSetup=setupPhoneLogin();
  const knownPhone=await knownSetup.registerSend.POST(request('/api/auth/phone/register/send',{phone:'0532 123 45 67'}));
  assert.equal(knownPhone.status,200);
  assert.equal((await knownPhone.json()).ok,true);
  assert.equal(knownSetup.requests.filter(call=>call.url.includes('/sms/v3/send/otp')).length,0);
  const knownRepeat=await knownSetup.registerSend.POST(request('/api/auth/phone/register/send',{phone:'0532 123 45 67'}));
  assert.equal(knownRepeat.status,429);

  const duplicateSetup=setupPhoneLogin({signupConflict:true});
  const sentDuplicate=await duplicateSetup.registerSend.POST(request('/api/auth/phone/register/send',{phone:'0532 765 43 21'}));
  assert.equal(sentDuplicate.status,200,await sentDuplicate.clone().text());
  const duplicateCode=duplicateSetup.otpCode();
  const duplicate=await duplicateSetup.register.POST(request('/api/auth/phone/register',{fullName:'Test Kişi',phone:'0532 765 43 21',password:'password123',accountType:'participant',code:duplicateCode}));
  assert.equal(duplicate.status,409);
  assert.match((await duplicate.json()).error,/zaten bir hesap var/);
});

test('phone registration requires the service role key before sending or consuming SMS codes',async()=>{
  const s=setupPhoneLogin({serviceKey:''});
  const sent=await s.registerSend.POST(request('/api/auth/phone/register/send',{phone:'0532 765 43 21'}));
  assert.equal(sent.status,503);
  assert.match((await sent.json()).error,/SUPABASE_SERVICE_ROLE_KEY/);
  const registered=await s.register.POST(request('/api/auth/phone/register',{fullName:'Test Kişi',phone:'0532 765 43 21',password:'password123',accountType:'participant',code:'123456'}));
  assert.equal(registered.status,503);
  assert.match((await registered.json()).error,/SUPABASE_SERVICE_ROLE_KEY/);
  assert.equal(s.requests.some(call=>call.url.includes('/sms/v3/send/otp')||call.url.includes('/auth/v1/admin/users')),false);
});

test('parallel SMS requests respect the shared resend cooldown',async()=>{
  const s=setupPhoneLogin();
  const responses=await Promise.all(Array.from({length:5},()=>s.send.POST(request('/api/auth/phone-login/send',{phone:'0532 123 45 67'}))));
  assert.equal(responses.filter(response=>response.status===200).length,1);
  assert.equal(responses.filter(response=>response.status===429).length,4);
  assert.equal(s.requests.filter(call=>call.url.includes('/sms/v3/send/otp')).length,1);
});

test('parallel OTP guesses cannot exceed the attempt limit',async()=>{
  const s=setupPhoneLogin();
  const sent=await s.send.POST(request('/api/auth/phone-login/send',{phone:'0532 123 45 67'}));
  assert.equal(sent.status,200,await sent.clone().text());
  const code=s.otpCode();
  const responses=await Promise.all(Array.from({length:10},()=>s.verify.POST(request('/api/auth/phone-login/verify',{phone:'0532 123 45 67',code:'000000'}))));
  assert.equal(responses.filter(response=>response.status===400).length,4);
  assert.equal(responses.filter(response=>response.status===429).length,6);
  const row=s.sqlite.prepare("SELECT attempts FROM phone_login_codes WHERE phone='+905321234567'").get();
  assert.equal(Number(row.attempts),5);
  const after=await s.verify.POST(request('/api/auth/phone-login/verify',{phone:'0532 123 45 67',code}));
  assert.equal(after.status,429);
});

test('phone and password login uses the derived phone account email',async()=>{
  const s=setupPhoneLogin({serviceKey:''});
  const loggedIn=await s.login.POST(request('/api/auth/phone/login',{phone:'0532 123 45 67',password:'password123'}));
  assert.equal(loggedIn.status,200,await loggedIn.clone().text());
  assert.equal((await loggedIn.json()).session,undefined);
  assert.match(loggedIn.headers.get('set-cookie')||'',/ct_session=/);
  const loginCall=s.requests.find(call=>call.url.includes('/auth/v1/token?grant_type=password'));
  assert.deepEqual(loginCall.body,{email:'905321234567@phone.connecttrail.app',password:'password123'});

  const wrongSetup=setupPhoneLogin({serviceKey:'',loginInvalid:true});
  const wrong=await wrongSetup.login.POST(request('/api/auth/phone/login',{phone:'0532 123 45 67',password:'wrong'}));
  assert.equal(wrong.status,400);
  assert.match((await wrong.json()).error,/Telefon numarası veya şifre hatalı/);
});
