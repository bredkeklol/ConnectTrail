const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');

function setup(){
  const sqlite=new DatabaseSync(':memory:');
  for(const file of fs.readdirSync('drizzle').filter(file=>/^\d{4}_.*\.sql$/.test(file)).sort())sqlite.exec(fs.readFileSync(`drizzle/${file}`,'utf8'));
  const now=new Date().toISOString();
  sqlite.prepare("INSERT INTO clubs (id,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?)").run('club-a','Test Kulübü','owner',now,now);
  sqlite.prepare("INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)").run(501,'club-a',JSON.stringify({id:501,name:'Canlı Yürüyüş',published:true,leadGuide:'Rehber',leadGuideUserId:'guide-id',sweepGuide:'Artçı',sweepGuideUserId:'sweep-id'}),now);
  sqlite.prepare("INSERT INTO event_responses (event_id,user_id,name,status,approved,updated_at) VALUES (?,?,?,?,?,?)").run(501,'participant-id','Katılımcı','joining',1,now);
  sqlite.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)").run('m-owner','club-a','owner-id','owner@example.com','owner','active','test',now);
  const db={prepare(sql){let args=[];const stmt=sqlite.prepare(sql);return{sql,bind(...a){args=a;return this},async first(){return stmt.get(...args)||null},async all(){return{results:stmt.all(...args)}},async run(){return stmt.run(...args)}}},async batch(statements){for(const statement of statements)await statement.run()}};
  const objects=new Map();
  const bucket={async put(key,bytes,options={}){objects.set(key,{bytes:new Uint8Array(bytes),contentType:options.httpMetadata?.contentType||'application/octet-stream'});return{}},async get(key){const item=objects.get(key);return item?{body:item.bytes,writeHttpMetadata(headers){headers.set('content-type',item.contentType)}}:null},async head(key){return objects.has(key)?{etag:'etag',uploaded:new Date()}:null},async delete(key){objects.delete(key)}};
  const env={DB:db,BUCKET:bucket};
  const identities={
    'Bearer guide-token':{id:'guide-id',email:'guide@example.com',phone:'',authorization:'Bearer guide-token'},
    'Bearer sweep-token':{id:'sweep-id',email:'sweep@example.com',phone:'',authorization:'Bearer sweep-token'},
    'Bearer participant-token':{id:'participant-id',email:'participant@example.com',phone:'',authorization:'Bearer participant-token'},
    'Bearer owner-token':{id:'owner-id',email:'owner@example.com',phone:'',authorization:'Bearer owner-token'},
  };
  const cache={};
  function load(file){
    if(cache[file])return cache[file];
    const module={exports:{}};
    const requireMock=name=>{
      if(name==='cloudflare:workers')return{env};
      if(name.endsWith('server-identity')){
        class IdentityError extends Error{constructor(message,status=401){super(message);this.status=status}}
        return{
          IdentityError,
          getIdentity:async request=>{const identity=identities[request.headers.get('authorization')||''];if(!identity)throw new IdentityError('Lütfen giriş yapın.',401);return identity},
          identityFailure:error=>Response.json({error:error.message},{status:error instanceof IdentityError?error.status:503}),
        };
      }
      if(name.endsWith('club-access-server'))return{getClubDirectory:async()=>null};
      if(name.endsWith('live-safety'))return load('app/live-safety.ts');
      if(name.endsWith('live-settings'))return load('app/live-settings.ts');
      if(name.endsWith('rate-limit'))return load('app/rate-limit.ts');
      throw new Error(name);
    };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
      module,exports:module.exports,require:requireMock,Response,Request,URL,Headers,AbortSignal,Date,Math,JSON,Array,String,Number,Boolean,Object,Promise,Set,Map,Error,Uint8Array,atob,crypto:require('node:crypto').webcrypto,
    });
    cache[file]=module.exports;
    return cache[file];
  }
  const api=load('app/api/live-walkers/route.ts');
  return {api,sqlite,objects};
}

const auth=(token)=>({authorization:`Bearer ${token}`,'content-type':'application/json'});

test('guide shares walked route and avatar with participants',async()=>{
  const s=setup();
  const guideUpdate=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('guide-token'),body:JSON.stringify({
    eventId:501,name:'Rehber',lat:41.01,lon:29.01,
    routePoints:[{lat:41.01,lon:29.01},{lat:41.02,lon:29.02}],trackStartedAt:Date.now()-60000,
    photo:'data:image/jpeg;base64,/9j/4A==',
  })}));
  assert.equal(guideUpdate.status,200,await guideUpdate.clone().text());

  const trackResponse=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&track=1',{headers:auth('participant-token')}));
  assert.equal(trackResponse.status,200,await trackResponse.clone().text());
  const track=await trackResponse.json();
  assert.equal(track.source,undefined);
  assert.equal(track.points.length,2);
  assert.deepEqual(track.points[0],{lat:41.01,lon:29.01});

  const listResponse=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501',{headers:auth('participant-token')}));
  assert.equal(listResponse.status,200,await listResponse.clone().text());
  const walkers=await listResponse.json();
  const guide=walkers.find(walker=>walker.userId==='guide-id');
  assert.ok(guide);
  assert.equal(guide.hasAvatar,true);
  assert.equal(guide.self,false);

  const avatarResponse=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&avatar=guide-id',{headers:auth('participant-token')}));
  assert.equal(avatarResponse.status,200);
  assert.equal(avatarResponse.headers.get('content-type'),'image/jpeg');
  assert.equal((await avatarResponse.arrayBuffer()).byteLength,4);
});

test('track endpoint returns planned-route fallback marker when the guide has not shared a track yet',async()=>{
  const s=setup();
  s.sqlite.prepare('UPDATE shared_events SET payload_json=? WHERE id=501').run(JSON.stringify({id:501,name:'Yürüyüş',published:true,leadGuide:'Rehber',leadGuideUserId:'guide-id',routePoints:[{lat:40,lon:29},{lat:40.1,lon:29.1}]}));
  const response=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&track=1',{headers:auth('participant-token')}));
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.source,'planned');
  assert.equal(body.points.length,2);
});

test('off-route alerts are created for approved participants and visible to the lead guide',async()=>{
  const s=setup();
  const guideLocation=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('guide-token'),body:JSON.stringify({eventId:501,name:'Rehber',lat:41.01,lon:29.01})}));
  assert.equal(guideLocation.status,200,await guideLocation.clone().text());
  const participantLocation=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,name:'Katılımcı',lat:41.05,lon:29.05})}));
  assert.equal(participantLocation.status,200,await participantLocation.clone().text());
  const alertResponse=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,action:'off-route',name:'Katılımcı',lat:41.05,lon:29.05,distanceM:120})}));
  assert.equal(alertResponse.status,200,await alertResponse.clone().text());
  const {alertId}=await alertResponse.json();
  assert.ok(alertId);

  const alertsResponse=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&alerts=1',{headers:auth('guide-token')}));
  assert.equal(alertsResponse.status,200,await alertsResponse.clone().text());
  const alerts=await alertsResponse.json();
  assert.equal(alerts.length,1);
  assert.equal(alerts[0].kind,'off-route');
  assert.equal(alerts[0].distanceM,120);

  const sweepResponse=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&alerts=1',{headers:auth('sweep-token')}));
  assert.equal(sweepResponse.status,200,await sweepResponse.clone().text());
  const sweepAlerts=await sweepResponse.json();
  assert.equal(sweepAlerts.length,1);
  assert.equal(sweepAlerts[0].kind,'off-route');

  const denied=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&alerts=1',{headers:auth('participant-token')}));
  assert.equal(denied.status,403);

  const acknowledged=await s.api.DELETE(new Request(`https://app.example/api/live-walkers?eventId=501&alertId=${encodeURIComponent(alertId)}`,{method:'DELETE',headers:auth('sweep-token')}));
  assert.equal(acknowledged.status,200,await acknowledged.clone().text());
});

test('off-route threshold settings are saved by the lead guide and read by participants',async()=>{
  const s=setup();
  const save=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('guide-token'),body:JSON.stringify({eventId:501,action:'settings',offRouteLimit:5,dataSendInterval:10})}));
  assert.equal(save.status,200,await save.clone().text());
  const read=await s.api.GET(new Request('https://app.example/api/live-walkers?eventId=501&settings=1',{headers:auth('participant-token')}));
  assert.equal(read.status,200,await read.clone().text());
  const settings=await read.json();
  assert.equal(settings.offRouteLimit,5);
  assert.equal(settings.dataSendInterval,10);
  const guideLocation=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('guide-token'),body:JSON.stringify({eventId:501,name:'Rehber',lat:41.01,lon:29.01})}));
  assert.equal(guideLocation.status,200,await guideLocation.clone().text());
  const belowLimit=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,action:'off-route',name:'Katılımcı',lat:41.05,lon:29.05,distanceM:4})}));
  assert.equal(belowLimit.status,409,await belowLimit.clone().text());
  const overLimit=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,action:'off-route',name:'Katılımcı',lat:41.05,lon:29.05,distanceM:6})}));
  assert.equal(overLimit.status,200,await overLimit.clone().text());
  const forbidden=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,action:'settings',offRouteLimit:20,dataSendInterval:5})}));
  assert.equal(forbidden.status,403);
});

test('a matching display name alone never grants lead-guide settings access',async()=>{
  const s=setup();
  s.sqlite.prepare('UPDATE shared_events SET payload_json=? WHERE id=501').run(JSON.stringify({id:501,name:'Canlı Yürüyüş',published:true,leadGuide:'Gönüllü Rehber'}));
  const now=new Date().toISOString();
  s.sqlite.prepare('INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)').run('m-participant','club-a','participant-id','participant@example.com','member','active','test',now);
  s.sqlite.prepare('INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run('profile-participant','club-a','member_profile',JSON.stringify({name:'Gönüllü Rehber'}),'participant-id',null,'participant-id',now,now);
  s.sqlite.prepare('INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,target_phone,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run('guide-participant','club-a','guide',JSON.stringify({name:'Gönüllü Rehber'}),'participant-id',null,'owner-id',now,now);
  const save=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,action:'settings',offRouteLimit:5,dataSendInterval:10})}));
  assert.equal(save.status,403,await save.clone().text());
});

test('participants cannot upload a shared guide route',async()=>{
  const s=setup();
  const response=await s.api.POST(new Request('https://app.example/api/live-walkers',{method:'POST',headers:auth('participant-token'),body:JSON.stringify({eventId:501,name:'Katılımcı',lat:41,lon:29,routePoints:[{lat:41,lon:29},{lat:41.1,lon:29.1}]})}));
  assert.equal(response.status,403);
});
