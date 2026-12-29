const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');

function transpile(file, requireMock){
  const module={exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
    module,exports:module.exports,require:requireMock,Response,Request,URL,Headers,AbortSignal,crypto:require('node:crypto').webcrypto,console,process,TextEncoder,Uint8Array,Uint32Array,
  });
  return module.exports;
}

test('Turkish mobile numbers are normalized to Netgsm E.164 format',()=>{
  const helpers=transpile('app/phone-verification.ts',name=>{throw new Error(name)});
  assert.equal(helpers.normalizeTurkishMobile('0532 123 45 67'),'+905321234567');
  assert.equal(helpers.normalizeTurkishMobile('5321234567'),'+905321234567');
  assert.equal(helpers.normalizeTurkishMobile('+90 532 123 45 67'),'+905321234567');
  assert.equal(helpers.normalizeTurkishMobile('905321234567'),'+905321234567');
  assert.equal(helpers.normalizeTurkishMobile('+1 555 123 4567'),null);
  assert.equal(helpers.normalizeTurkishMobile('0532123456'),null);
});

test('international numbers accept the selected country code while Turkish mobile rules stay intact',()=>{
  const helpers=transpile('app/phone-verification.ts',name=>{throw new Error(name)});
  assert.equal(helpers.normalizeInternationalMobile('+90 532 123 45 67'),'+905321234567');
  assert.equal(helpers.normalizeInternationalMobile('0532 123 45 67'),'+905321234567');
  assert.equal(helpers.normalizeInternationalMobile('+1 555 123 4567'),'+15551234567');
  assert.equal(helpers.normalizeInternationalMobile('+44 7700 900123'),'+447700900123');
  assert.equal(helpers.normalizeInternationalMobile('+90 123 456 78 90'),null);
  assert.equal(helpers.normalizeInternationalMobile('12345'),null);
});

function setupNetgsm(){
  const sqlite=new DatabaseSync(':memory:');
  for(const file of fs.readdirSync('drizzle').filter(file=>/^\d{4}_.*\.sql$/.test(file)).sort())sqlite.exec(fs.readFileSync(`drizzle/${file}`,'utf8'));
  const db={prepare(sql){let args=[];const stmt=sqlite.prepare(sql);return{sql,bind(...a){args=a;return this},async first(){return stmt.get(...args)||null},async all(){return{results:stmt.all(...args)}},async run(){return stmt.run(...args)}}},async batch(statements){for(const statement of statements)await statement.run()}};
  const requests=[];let otpResponse=()=>Response.json({jobId:'job-1'},{status:202});
  let sendersResponse=()=>Response.json({count:1,senders:[{name:'CONNECTTRAIL',type:'ALPHANUMERIC',usable:true,reason:null}]});
  const env={DB:db,NETGSM_REFRESH_TOKEN:'api-key-1',NETGSM_SENDER:'CONNECTTRAIL'};
  const cache={};
  const requestMock=async(url,init)=>{
    requests.push({url:String(url),init});
    if(String(url).includes('/auth/v3/token/refresh'))return Response.json({access_token:'access-1',refresh_token:'refresh-1',expires_in:86400,scope:'sms'});
    if(String(url).includes('/sms/v3/send/otp'))return otpResponse(String(url),init);
    if(String(url).includes('/sms/v3/senders'))return sendersResponse();
    return new Response('unexpected',{status:500});
  };
  function load(file){
    if(cache[file])return cache[file];
    const module={exports:{}};
    const requireMock=name=>{
      if(name.endsWith('auth-cookies'))return load('app/auth-cookies.ts');
      if(name==='cloudflare:workers')return{env};
      if(name.endsWith('server-identity'))return{
        IdentityError:class IdentityError extends Error{constructor(message,status=401){super(message);this.status=status}},
        getAuthenticatedIdentity:async()=>({id:'user-1',email:'user@example.com',phone:'',authorization:'Bearer test'}),
        identityFailure:error=>Response.json({error:error.message},{status:error.status||503}),
      };
      if(name.endsWith('rate-limit')||name.endsWith('phone-store')||name.endsWith('phone-verification')||name.endsWith('netgsm')){
        const target=name.endsWith('rate-limit')?'app/rate-limit.ts':name.endsWith('phone-store')?'app/phone-store.ts':name.endsWith('phone-verification')?'app/phone-verification.ts':'app/netgsm.ts';
        return load(target);
      }
      throw new Error(name);
    };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
      module,exports:module.exports,require:requireMock,Response,Request,URL,Headers,AbortSignal,crypto:require('node:crypto').webcrypto,console,process,TextEncoder,Uint8Array,Uint32Array,fetch:requestMock,Date,Math,JSON,Array,String,Number,Object,Promise,
    });
    cache[file]=module.exports;
    return cache[file];
  }
  return{
    send:load('app/api/phone/send/route.ts'),
    verify:load('app/api/phone/verify/route.ts'),
    status:load('app/api/phone/status/route.ts'),
    sqlite,requests,env,db,
    failOtp:()=>{otpResponse=()=>Response.json({code:'INSUFFICIENT_CREDIT',message:'no credit'},{status:422})},
    succeedOtp:()=>{otpResponse=()=>Response.json({jobId:'job-2'},{status:202})},
    setSenders:names=>{sendersResponse=()=>Response.json({count:names.length,senders:names.map(name=>({name,type:'ALPHANUMERIC',usable:true,reason:null}))})},
  };
}

const request=(path,body)=>new Request('https://app.example'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer test','content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});

test('Netgsm OTP send, cooldown, verify and status flow works end to end',async()=>{
  const s=setupNetgsm();
  const sent=await s.send.POST(request('/api/phone/send',{phone:'0532 123 45 67'}));
  assert.equal(sent.status,200,await sent.clone().text());
  const sentBody=await sent.json();
  assert.equal(sentBody.phone,'+905321234567');
  assert.equal(sentBody.expiresInSeconds,300);
  const otpCall=s.requests.find(call=>call.url.includes('/sms/v3/send/otp'));
  assert.ok(otpCall);
  assert.equal(otpCall.init.headers.authorization,'Bearer access-1');
  const otpBody=JSON.parse(otpCall.init.body);
  assert.equal(otpBody.sender,'CONNECTTRAIL');
  assert.equal(otpBody.recipient,'+905321234567');
  const code=otpBody.text.match(/\b(\d{6})\b/)?.[1];
  assert.ok(code);
  assert.equal(s.requests.filter(call=>call.url.includes('/auth/v3/token/refresh')).length,1);

  const cooldown=await s.send.POST(request('/api/phone/send',{phone:'0532 123 45 67'}));
  assert.equal(cooldown.status,429);

  const wrong=await s.verify.POST(request('/api/phone/verify',{code:'000000'}));
  assert.equal(wrong.status,400);
  assert.match((await wrong.json()).error,/Kod hatalı/);

  const verified=await s.verify.POST(request('/api/phone/verify',{code}));
  assert.equal(verified.status,200,await verified.clone().text());
  assert.equal((await verified.json()).verified,true);

  const status=await s.status.GET(request('/api/phone/status'));
  assert.equal(status.status,200);
  assert.deepEqual(await status.json(),{verified:true,phone:'+905321234567'});

  const resend=await s.send.POST(request('/api/phone/send',{phone:'0532 123 45 67'}));
  assert.equal(resend.status,200);
  assert.equal((await resend.json()).verified,true);
});

test('failed Netgsm send clears pending code so the user can retry',async()=>{
  const s=setupNetgsm();
  s.failOtp();
  const failed=await s.send.POST(request('/api/phone/send',{phone:'+90 555 111 22 33'}));
  assert.equal(failed.status,502);
  assert.match((await failed.json()).error,/OTP bakiyesi/);
  const row=s.sqlite.prepare("SELECT last_sent_at,code_hash FROM phone_verifications WHERE user_id='user-1'").get();
  assert.equal(Number(row.last_sent_at),0);
  assert.equal(row.code_hash,null);
  s.succeedOtp();
  const retry=await s.send.POST(request('/api/phone/send',{phone:'+90 555 111 22 33'}));
  assert.equal(retry.status,200,await retry.clone().text());
});

test('invalid phone numbers are rejected before calling Netgsm',async()=>{
  const s=setupNetgsm();
  const invalid=await s.send.POST(request('/api/phone/send',{phone:'12345'}));
  assert.equal(invalid.status,400);
  assert.equal(s.requests.length,0);
});

test('registered usable Netgsm sender is discovered when NETGSM_SENDER is not configured',async()=>{
  const s=setupNetgsm();
  s.env.NETGSM_SENDER='';
  const sent=await s.send.POST(request('/api/phone/send',{phone:'0532 123 45 67'}));
  assert.equal(sent.status,200,await sent.clone().text());
  const senderCall=s.requests.find(call=>call.url.includes('/sms/v3/senders'));
  assert.ok(senderCall);
  assert.equal(senderCall.init.headers.authorization,'Bearer access-1');
  const otpCall=s.requests.find(call=>call.url.includes('/sms/v3/send/otp'));
  assert.equal(JSON.parse(otpCall.init.body).sender,'CONNECTTRAIL');
});

test('missing Netgsm sender returns a configuration error without sending SMS',async()=>{
  const s=setupNetgsm();
  s.env.NETGSM_SENDER='';
  s.setSenders([]);
  const failed=await s.send.POST(request('/api/phone/send',{phone:'0532 123 45 67'}));
  assert.equal(failed.status,503);
  assert.match((await failed.json()).error,/kayıtlı gönderici başlığı yok/);
  assert.equal(s.requests.filter(call=>call.url.includes('/sms/v3/send/otp')).length,0);
  const row=s.sqlite.prepare("SELECT last_sent_at,code_hash FROM phone_verifications WHERE user_id='user-1'").get();
  assert.equal(Number(row.last_sent_at),0);
  assert.equal(row.code_hash,null);
});
