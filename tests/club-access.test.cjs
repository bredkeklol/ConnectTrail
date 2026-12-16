const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');const ts=require('typescript');const {DatabaseSync}=require('node:sqlite');
function setup(){
 const sqlite=new DatabaseSync(':memory:');
 for(const file of fs.readdirSync('drizzle').filter(file=>/^\d{4}_.*\.sql$/.test(file)).sort())sqlite.exec(fs.readFileSync(`drizzle/${file}`,'utf8'));
 const db={prepare(sql){let args=[];const stmt=sqlite.prepare(sql);return {sql,bind(...a){args=a;return this},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return stmt.run(...args)}}},async batch(statements){for(const statement of statements)await statement.run()}};
 const profileStore=new Map();const objects=new Map();const bucket={async put(key,bytes,options={}){const object={bytes:new Uint8Array(bytes),contentType:options.httpMetadata?.contentType||'application/octet-stream',uploaded:new Date(),etag:`etag-${Date.now()}-${Math.random()}`};objects.set(key,object);return object},async get(key){const item=objects.get(key);return item?{body:item.bytes,writeHttpMetadata(headers){headers.set('content-type',item.contentType)}}:null},async head(key){const item=objects.get(key);return item?{etag:item.etag,uploaded:item.uploaded}:null},async delete(key){objects.delete(key)}};const env={DB:db,BUCKET:bucket,CLUB_OWNER_EMAIL:'owner@example.com',CLUB_DATA_ENCRYPTION_KEY:'test-secret'};let user={id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'};
 const cache={};function load(file){if(cache[file])return cache[file];const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,require(name){if(name==='cloudflare:workers')return {env};if(name.endsWith('supabase-auth'))return {SUPABASE_URL:'https://auth.example',SUPABASE_PUBLISHABLE_KEY:'public',supabaseLoadAccountProfile:async(_token,id)=>profileStore.get(id)||null,supabaseSaveAccountProfile:async(_token,profile)=>{profileStore.set(profile.id,profile);return profile}};if(name.endsWith('server-identity'))return load('app/server-identity.ts');if(name.endsWith('club-access-server'))return load('app/club-access-server.ts');if(name.endsWith('past-event-archive'))return {archivePastEvent:event=>event,istanbulToday:()=>new Date().toISOString().slice(0,10)};if(name.endsWith('club-data-security'))return {encryptClubIdentity:async value=>value,decryptClubIdentity:async value=>value,parseProfilePhoto:()=>({bytes:new Uint8Array([1]),contentType:'image/jpeg'})};throw new Error(name)},Response,Request,Headers,URL,AbortSignal,crypto:require('node:crypto').webcrypto,fetch:async url=>String(url).includes('/rest/v1/account_approvals')?Response.json([{status:user.approval_status||'approved'}]):Response.json(user)});return cache[file]=module.exports}
 return {api:load('app/api/club-access/route.ts'),clubs:load('app/api/clubs/route.ts'),clubData:load('app/api/club-data/route.ts'),events:load('app/api/events/route.ts'),memberProfile:load('app/api/member-profile/route.ts'),memberPhoto:load('app/api/member-profile/photo/route.ts'),clubLogo:load('app/api/club-logo/route.ts'),memberships:load('app/api/club-memberships/route.ts'),server:load('app/club-access-server.ts'),sqlite,env,profileStore,user(u){user=u}};
}
const request=(body,token=true,clubId='')=>new Request('https://test/api/club-access',{method:body?'POST':'GET',headers:{...(token?{authorization:'Bearer test'}:{}),...(clubId?{'x-connecttrail-club-id':clubId}:{})},...(body?{body:JSON.stringify(body)}:{})});
test('club logo is shared from one per-club server object and only managers can replace it',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const headers={authorization:'Bearer test','x-connecttrail-club-id':owner.clubId,'content-type':'application/json'};
 const save=()=>s.clubLogo.POST(new Request('https://test/api/club-logo',{method:'POST',headers,body:JSON.stringify({image:'data:image/jpeg;base64,QQ=='})}));
 let response=await save();assert.equal(response.status,200);const first=await response.json();assert.match(first.url,/clubId=/);
 response=await s.clubLogo.GET(new Request(`https://test${first.url}`));assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/jpeg');assert.equal((await response.arrayBuffer()).byteLength,1);
 const metadata=await s.clubLogo.GET(new Request(`https://test/api/club-logo?meta=1&clubId=${owner.clubId}`,{headers:{authorization:'Bearer test'}}));const stored=await metadata.json();assert.match(stored.url,new RegExp(`clubId=${owner.clubId}`));assert.match(stored.url,/&v=/);
 s.user({id:'outsider',email:'outside@example.com',email_confirmed_at:'2026-01-01'});response=await save();assert.equal(response.status,403);
});
test('an assigned lead guide can load only their event attendee rows for the pre-walk attendance check',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const now=new Date().toISOString();
 for(const [eventId,leadId,name] of [[950,'guide-id','My event attendee'],[951,'other-guide','Other event attendee']]){
  s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(eventId,owner.clubId,JSON.stringify({id:eventId,name:'Walk',published:true,leadGuideUserId:leadId}),now);
  s.sqlite.prepare('INSERT INTO event_responses (event_id,user_id,name,status,approved,updated_at) VALUES (?,?,?,?,?,?)').run(eventId,`participant-${eventId}`,name,'joining',1,now);
 }
 s.sqlite.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?,'member','active','test',?)").run('guide-membership',owner.clubId,'guide-id','guide@example.com',now);
 s.user({id:'guide-id',email:'guide@example.com',email_confirmed_at:'2026-01-01'});
 const response=await s.events.GET(new Request('https://test/api/events?scope=manager',{headers:{authorization:'Bearer test','x-connecttrail-club-id':owner.clubId}}));
 assert.equal(response.status,200);assert.deepEqual(Array.from((await response.json()),row=>[row.eventId,row.name]),[[950,'My event attendee']]);
});
test('a published club event is saved centrally and visible to other signed-in members',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const eventId=1770012345678;
 const event={id:eventId,name:'Tüm üyeler için yürüyüş',date:'20 Kasım 2026',rawDate:'2026-11-20',time:'07:30',point:'Buluşma alanı',capacity:'20',routeType:'Tek yön',published:true,publishedAt:new Date().toISOString()};
 const publish=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json','x-connecttrail-club-id':owner.clubId},body:JSON.stringify({action:'publish',event})}));
 assert.equal(publish.status,200,await publish.clone().text());assert.equal((await publish.json()).ok,true);
 s.user({id:'member-one',email:'member@example.com',email_confirmed_at:'2026-01-01'});
 const listing=await s.events.GET(new Request('https://test/api/events',{headers:{authorization:'Bearer test'}}));
 assert.equal(listing.status,200,await listing.clone().text());
 const visible=(await listing.json()).find(item=>item.id===eventId);assert.ok(visible);assert.equal(visible.name,event.name);assert.equal(visible.clubId,owner.clubId);assert.equal(visible.published,true);
});
test('an unapproved joining response appears in the club manager attendance list',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const now=new Date().toISOString();const eventId=1770012345689;
 s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(eventId,owner.clubId,JSON.stringify({id:eventId,name:'Katılımcı listesi testi',published:true,capacity:'10',leadGuide:'Rehber',sweepGuide:'Artçı'}),now);
 s.user({id:'attendee-id',email:'attendee@example.com',email_confirmed_at:'2026-01-01'});
 const submit=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action:'response',eventId,status:'joining',name:'Deneme Katılımcı'})}));
 assert.equal(submit.status,200,await submit.clone().text());assert.equal((await submit.json()).approved,false);
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 const listing=await s.events.GET(new Request('https://test/api/events?scope=manager',{headers:{authorization:'Bearer test','x-connecttrail-club-id':owner.clubId}}));
 assert.equal(listing.status,200,await listing.clone().text());const rows=await listing.json();assert.deepEqual(rows.map(row=>[row.eventId,row.userId,row.name,row.status,Boolean(row.approved)]),[[eventId,'attendee-id','Deneme Katılımcı','joining',false]]);
});
test('owner grants, assistant cannot grant, revocation removes access, user metadata cannot grant owner role',async()=>{
 const s=setup();assert.equal((await s.api.GET(request(null,false))).status,401);
 assert.equal((await s.api.POST(request({email:'Helper@Example.com',action:'add'}))).status,200);
 assert.equal((await (await s.api.GET(request())).json()).assistants.length,1);
 s.user({id:'helper-id',email:'helper@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.server.getClubAccess(request())).role,'assistant');
 assert.equal((await s.api.POST(request({email:'other@example.com',action:'add'}))).status,403);
 s.user({id:'other-id',email:'other@example.com',email_confirmed_at:'2026-01-01',user_metadata:{role:'owner'}});
 await assert.rejects(()=>s.server.getClubAccess(request()),error=>error.status===403);
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.api.POST(request({email:'helper@example.com',action:'remove'}))).status,200);
 s.user({id:'helper-id',email:'helper@example.com',email_confirmed_at:'2026-01-01'});
 await assert.rejects(()=>s.server.getClubAccess(request()),error=>error.status===403);
 s.user({id:'owner-id',email:'owner@example.com',approval_status:'pending'});
 assert.equal((await s.api.GET(request())).status,403);
});

test('owner selects an active registered club member and revocation keeps their membership',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const now=new Date().toISOString();
 s.sqlite.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,?,'member','active','test',?)").run('registered-member',owner.clubId,'registered-user','registered@example.com',now);
 s.sqlite.prepare("INSERT INTO club_records_clean_v535 (id,club_id,kind,payload_json,target_user_id,created_by,created_at,updated_at) VALUES (?,?, 'member_profile',?,?,?, ?,?)").run('profile-registered',owner.clubId,JSON.stringify({name:'Ayşe Yılmaz'}),'registered-user','test',now,now);
 const listing=await (await s.api.GET(request())).json();assert.deepEqual(Array.from(listing.eligibleUsers,user=>[user.userId,user.name]),[['registered-user','Ayşe Yılmaz']]);
 assert.equal((await s.api.POST(request({action:'add',userId:'unregistered-user'}))).status,404);
 assert.equal((await s.api.POST(request({action:'add',userId:'registered-user'}))).status,200);
 s.user({id:'registered-user',email:'registered@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.server.getClubAccess(request())).role,'assistant');
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.api.POST(request({action:'remove',email:'registered@example.com',userId:'registered-user'}))).status,200);
 s.user({id:'registered-user',email:'registered@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.server.getClubAccess(request())).role,'member');
});

test('new club ownership and assistant access stay scoped to that club',async()=>{
 const s=setup();
 assert.equal((await s.api.POST(request({email:'helper@example.com',action:'add'}))).status,200);
 const made=await s.clubs.POST(new Request('https://test/api/clubs',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({name:'İkinci Kulüp'})}));
 assert.equal(made.status,201);const {club}=await made.json();
 s.user({id:'helper-id',email:'helper@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.server.getClubAccess(request(null,true,club.id)).then(()=>({status:200}),error=>({status:error.status}))).status,403);
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.api.POST(request({email:'helper@example.com',action:'add'},true,club.id))).status,200);
 s.user({id:'helper-id',email:'helper@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.server.getClubAccess(request(null,true,club.id))).role,'assistant');
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 assert.equal((await s.api.POST(request({email:'helper@example.com',action:'remove'},true,club.id))).status,200);
 s.user({id:'helper-id',email:'helper@example.com',email_confirmed_at:'2026-01-01'});
 await assert.rejects(()=>s.server.getClubAccess(request(null,true,club.id)),error=>error.status===403);
 assert.equal((await s.server.getClubAccess(request())).role,'assistant');
});

test('club records are isolated when the same owner switches clubs',async()=>{
 const s=setup();
 const add=await s.clubData.POST(new Request('https://test/api/club-data',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action:'guide.add',name:'Rehber Bir',email:'guide@example.com',phone:'+90 555 111 22 33',clubName:'Ana kulüp'})}));
 assert.equal(add.status,200);
 const made=await s.clubs.POST(new Request('https://test/api/clubs',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({name:'Diğer kulüp'})}));
 const {club}=await made.json();
 const other=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test','x-connecttrail-club-id':club.id}}));
 assert.equal(other.status,200);assert.deepEqual((await other.json()).guides,[]);
 const legacy=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test','x-connecttrail-club-id':'primary-club-clean-v433'}}));
 assert.equal(legacy.status,200);assert.equal((await legacy.json()).guides.length,1);
});

test('email invitation links an email-only signup to the club guide record',async()=>{
 const s=setup();
 const add=await s.clubData.POST(new Request('https://test/api/club-data',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action:'guide.add',name:'E-posta Rehberi',email:'Guide@Example.com',phone:'+90 555 333 44 55',clubName:'Ana kulüp'})}));
 assert.equal(add.status,200);
 const {invitation}=await add.json();
 s.user({id:'guide-user-id',email:'guide@example.com',email_confirmed_at:'2026-01-01'});
 const directory=await s.server.getClubDirectory(request());
 assert.equal(directory.memberships[0].role,'member');
 const visible=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test'}}));
 assert.equal((await visible.json()).invitations[0].email,'guide@example.com');
 const answered=await s.clubData.POST(new Request('https://test/api/club-data',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action:'invitation.respond',invitationId:invitation.id,status:'accepted'})}));
 const answerBody=await answered.json();assert.equal(answered.status,200,JSON.stringify(answerBody));
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 const ownerData=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test'}}));
 const result=await ownerData.json();
 assert.equal(result.guides[0].email,'guide@example.com');
 assert.equal(result.guides[0].pending,false);
 assert.equal(result.guides[0].invitationStatus,'accepted');
});

test('thinking participant invite is stored only for that participant and checks remaining capacity',async()=>{
 const s=setup();const ownerRequest=new Request('https://test/api/club-data',{headers:{authorization:'Bearer test'}});
 const owner=await s.server.getClubAccess(ownerRequest);const now=new Date().toISOString();
 s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(901,owner.clubId,JSON.stringify({id:901,name:'Pazar yürüyüşü',capacity:'2',published:true}),now);
 s.sqlite.prepare('INSERT INTO event_responses (event_id,user_id,name,status,approved,updated_at) VALUES (?,?,?,?,?,?)').run(901,'participant-one','Ayşe Yılmaz','thinking',0,now);
 const send=await s.clubData.POST(new Request('https://test/api/club-data',{method:'POST',headers:{authorization:'Bearer test','x-connecttrail-club-id':owner.clubId,'content-type':'application/json'},body:JSON.stringify({action:'attendance.invite',eventId:901,userId:'participant-one'})}));
 assert.equal(send.status,200,await send.clone().text());const notice=(await send.json()).notification;assert.equal(notice.message,'Katılmak istiyorsanız yerimiz var. Etkinlik sayfasından “Katılıyorum” seçin.');
 const saved=s.sqlite.prepare("SELECT target_user_id,payload_json FROM club_records_clean_v535 WHERE kind='announcement'").get();assert.equal(saved.target_user_id,'participant-one');assert.equal(JSON.parse(saved.payload_json).kind,'attendance-invite');
 for(const [id,userId,email] of [['member-one','participant-one','one@example.com'],['member-two','participant-two','two@example.com']])s.sqlite.prepare("INSERT INTO club_memberships (id,club_id,user_id,email,role,status,created_by,created_at) VALUES (?,?,?,? ,'member','active','test',?)").run(id,owner.clubId,userId,email,now);
 s.user({id:'participant-one',email:'one@example.com',email_confirmed_at:'2026-01-01'});
 const first=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test','x-connecttrail-club-id':owner.clubId}}));assert.equal((await first.json()).announcements.length,1);
 s.user({id:'participant-two',email:'two@example.com',email_confirmed_at:'2026-01-01'});
 const second=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test','x-connecttrail-club-id':owner.clubId}}));assert.equal((await second.json()).announcements.length,0);
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(902,owner.clubId,JSON.stringify({id:902,name:'Dolu etkinlik',capacity:'1',published:true}),now);
 s.sqlite.prepare('INSERT INTO event_responses (event_id,user_id,name,status,approved,updated_at) VALUES (?,?,?,?,?,?)').run(902,'participant-three','Zeynep A','thinking',0,now);
 s.sqlite.prepare('INSERT INTO event_responses (event_id,user_id,name,status,approved,updated_at) VALUES (?,?,?,?,?,?)').run(902,'participant-four','Mehmet B','joining',1,now);
 const full=await s.clubData.POST(new Request('https://test/api/club-data',{method:'POST',headers:{authorization:'Bearer test','x-connecttrail-club-id':owner.clubId,'content-type':'application/json'},body:JSON.stringify({action:'attendance.invite',eventId:902,userId:'participant-three'})}));
 assert.equal(full.status,409);assert.match((await full.json()).error,/kontenjanı dolu/i);
});

test('participant membership applications persist per club and manager approval activates membership without adding a guide',async()=>{
 const s=setup();
 const made=await s.clubs.POST(new Request('https://test/api/clubs',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({name:'Dağ Yolu Kulübü'})}));
 const {club}=await made.json();
 s.user({id:'participant-id',email:'participant@example.com',email_confirmed_at:'2026-01-01'});
 const apply=await s.memberships.POST(new Request('https://test/api/club-memberships',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action:'request',clubId:club.id,name:'Yeni Katılımcı',phone:'+90 555 111 22 33'})}));
 assert.equal(apply.status,201);assert.equal((await apply.json()).status,'pending');
 const repeated=await s.memberships.POST(new Request('https://test/api/club-memberships',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action:'request',clubId:club.id,name:'Yeni Katılımcı'})}));
 assert.equal(repeated.status,200);
 const before=await s.memberships.GET(new Request(`https://test/api/club-memberships?clubId=${club.id}`,{headers:{authorization:'Bearer test'}}));assert.equal((await before.json()).status,'pending');
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 const pending=await s.memberships.GET(new Request('https://test/api/club-memberships?scope=manager',{headers:{authorization:'Bearer test','x-connecttrail-club-id':club.id}}));
 const rows=(await pending.json()).requests;assert.equal(rows.length,1);assert.equal(rows[0].name,'Yeni Katılımcı');
 const decision=await s.memberships.POST(new Request('https://test/api/club-memberships',{method:'POST',headers:{authorization:'Bearer test','x-connecttrail-club-id':club.id,'content-type':'application/json'},body:JSON.stringify({action:'decide',userId:'participant-id',status:'approved'})}));
 assert.equal(decision.status,200);assert.equal((await decision.json()).status,'approved');
 s.sqlite.prepare("UPDATE club_memberships SET user_id=NULL WHERE club_id=? AND email=?").run(club.id,'participant@example.com');
 s.user({id:'participant-id',email:'participant@example.com',email_confirmed_at:'2026-01-01'});
 const profile=await s.memberProfile.POST(new Request('https://test/api/member-profile',{method:'POST',headers:{authorization:'Bearer test','x-connecttrail-club-id':'wrong-stale-club','content-type':'application/json'},body:JSON.stringify({name:'Yeni Ad Soyad',phone:'+90 555 999 88 77',countryCode:'TR',email:'participant@example.com',identity:'12345678901',photo:'data:image/jpeg;base64,AAAA'})}));
 assert.equal(profile.status,200);
 const ownProfile=await s.memberProfile.GET(new Request('https://test/api/member-profile',{headers:{authorization:'Bearer test'}}));assert.equal((await ownProfile.json()).memberProfile.name,'Yeni Ad Soyad');
 s.user({id:'owner-id',email:'owner@example.com',email_confirmed_at:'2026-01-01'});
 const records=await s.clubData.GET(new Request('https://test/api/club-data',{headers:{authorization:'Bearer test','x-connecttrail-club-id':club.id}}));const clubData=await records.json();assert.deepEqual(clubData.guides,[]);assert.equal(clubData.members.length,1);assert.equal(clubData.members[0].name,'Yeni Ad Soyad');assert.equal(clubData.members[0].phone,'+90 555 999 88 77');assert.equal(clubData.members[0].identity,'12345678901');assert.match(clubData.members[0].photo,/member_profile/);assert.match(clubData.members[0].photo,/clubId=/);assert.equal(clubData.members[0].guideEligible,false);
 assert.match(clubData.members[0].photo,/api\/member-profile\/photo/);
 s.env.BUCKET.get=async()=>({body:new Blob(['photo']),writeHttpMetadata(headers){headers.set('content-type','image/jpeg')}});
 const photo=await s.memberPhoto.GET(new Request(`https://test${clubData.members[0].photo}`,{headers:{authorization:'Bearer test'}}));assert.equal(photo.status,200,await photo.clone().text());assert.equal(photo.headers.get('content-type'),'image/jpeg');
 s.user({id:'participant-id',email:'participant@example.com',email_confirmed_at:'2026-01-01'});
 const directory=await s.server.getClubDirectory(request());assert.equal(directory.memberships.some(row=>row.id===club.id&&row.role==='member'),true);
});

test('participant profile photo is stored on the account even without an active club membership',async()=>{
 const s=setup();s.user({id:'independent-participant',email:'solo@example.com',email_confirmed_at:'2026-01-01'});
 const saved=await s.memberProfile.POST(new Request('https://test/api/member-profile',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({name:'Solo Katılımcı',phone:'+90 555 123 4567',countryCode:'TR',email:'solo@example.com',photo:'data:image/jpeg;base64,AAAA'})}));
 assert.equal(saved.status,200);const result=await saved.json();assert.equal(result.linkedToClub,false);assert.equal(result.memberProfile.photo,'/api/member-profile/photo?userId=independent-participant');
 assert.equal(s.profileStore.get('independent-participant').avatar_url,result.memberProfile.photo);
 const loaded=await s.memberProfile.GET(new Request('https://test/api/member-profile',{headers:{authorization:'Bearer test'}}));assert.equal((await loaded.json()).memberProfile.photo,result.memberProfile.photo);
 let fetchedKey='';s.env.BUCKET.get=async key=>{fetchedKey=key;return{body:new Blob(['photo']),writeHttpMetadata(headers){headers.set('content-type','image/jpeg')}}};
 const photo=await s.memberPhoto.GET(new Request(`https://test${result.memberProfile.photo}`,{headers:{authorization:'Bearer test'}}));assert.equal(photo.status,200);assert.equal(fetchedKey,'clean-v535/member-profile/independent-participant/avatar');
});

test('browsing the public club directory does not silently enroll a participant',async()=>{
 const s=setup();
 const made=await s.clubs.POST(new Request('https://test/api/clubs',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({name:'Açık Kulüp'})}));
 const {club}=await made.json();s.user({id:'visitor-id',email:'visitor@example.com',email_confirmed_at:'2026-01-01'});
 const response=await s.clubs.GET(new Request('https://test/api/clubs?directory=1',{headers:{authorization:'Bearer test'}}));
 const rows=(await response.json()).clubs;assert.equal(rows.find(row=>row.id===club.id).membershipStatus,null);
});

test('event responses require a published open event and do not enroll the responder into the club',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const now=new Date().toISOString();const eventId=1770012345691;
 s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(eventId,owner.clubId,JSON.stringify({id:eventId,name:'Taslak',published:false}),now);
 s.user({id:'attendee-id',email:'attendee@example.com',email_confirmed_at:'2026-01-01'});
 const headers={authorization:'Bearer test','content-type':'application/json'};
 const closed=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers,body:JSON.stringify({action:'response',eventId,status:'joining',name:'Katılımcı'})}));
 assert.equal(closed.status,409);
 s.sqlite.prepare('UPDATE shared_events SET payload_json=? WHERE id=?').run(JSON.stringify({id:eventId,name:'Yürüyüş',published:true}),eventId);
 const open=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers,body:JSON.stringify({action:'response',eventId,status:'joining',name:'Katılımcı'})}));
 assert.equal(open.status,200);
 const membership=s.sqlite.prepare("SELECT COUNT(*) AS count FROM club_memberships WHERE user_id='attendee-id'").get();
 assert.equal(Number(membership.count),0);
});

test('live start is limited to club managers or the assigned lead guide',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const now=new Date().toISOString();const eventId=1770012345692;
 s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(eventId,owner.clubId,JSON.stringify({id:eventId,name:'Canlı yürüyüş',published:true,leadGuideUserId:'guide-id'}),now);
 const headers={authorization:'Bearer test','content-type':'application/json','x-connecttrail-club-id':owner.clubId};
 s.user({id:'outsider-id',email:'outsider@example.com',email_confirmed_at:'2026-01-01'});
 const denied=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers,body:JSON.stringify({action:'live-start',event:{id:eventId,published:true}})}));
 assert.equal(denied.status,403);
 assert.equal(JSON.parse(s.sqlite.prepare('SELECT payload_json FROM shared_events WHERE id=?').get(eventId).payload_json).liveStartedAt,undefined);
 s.user({id:'guide-id',email:'guide@example.com',email_confirmed_at:'2026-01-01'});
 const allowed=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers,body:JSON.stringify({action:'live-start',event:{id:eventId,published:true}})}));
 assert.equal(allowed.status,200,await allowed.clone().text());
 assert.ok(JSON.parse(s.sqlite.prepare('SELECT payload_json FROM shared_events WHERE id=?').get(eventId).payload_json).liveStartedAt);
});

test('attendance approval targets one account even when participant names match',async()=>{
 const s=setup();const owner=await s.server.getClubAccess(request());const now=new Date().toISOString();const eventId=1770012345693;
 s.sqlite.prepare('INSERT INTO shared_events (id,club_id,payload_json,updated_at) VALUES (?,?,?,?)').run(eventId,owner.clubId,JSON.stringify({id:eventId,name:'Onay testi',published:true,capacity:'10'}),now);
 for(const userId of ['user-one','user-two'])s.sqlite.prepare('INSERT INTO event_responses (event_id,user_id,name,status,approved,updated_at) VALUES (?,?,?,?,?,?)').run(eventId,userId,'Ayşe Yılmaz','joining',0,now);
 const headers={authorization:'Bearer test','content-type':'application/json','x-connecttrail-club-id':owner.clubId};
 const byName=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers,body:JSON.stringify({action:'approve',eventId,name:'Ayşe Yılmaz'})}));
 assert.equal(byName.status,409);
 const byId=await s.events.POST(new Request('https://test/api/events',{method:'POST',headers,body:JSON.stringify({action:'approve',eventId,userId:'user-two'})}));
 assert.equal(byId.status,200,await byId.clone().text());
 assert.equal(Number(s.sqlite.prepare("SELECT approved FROM event_responses WHERE event_id=? AND user_id='user-two'").get(eventId).approved),1);
 assert.equal(Number(s.sqlite.prepare("SELECT approved FROM event_responses WHERE event_id=? AND user_id='user-one'").get(eventId).approved),0);
});

test('participant profile email always comes from the verified account',async()=>{
 const s=setup();s.user({id:'solo-id',email:'verified@example.com',email_confirmed_at:'2026-01-01'});
 const saved=await s.memberProfile.POST(new Request('https://test/api/member-profile',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({name:'Doğrulanmış',phone:'+90 555 123 4567',countryCode:'TR',email:'spoof@example.com'})}));
 assert.equal(saved.status,200,await saved.clone().text());
 assert.equal((await saved.json()).memberProfile.email,'verified@example.com');
 const loaded=await s.memberProfile.GET(new Request('https://test/api/member-profile',{headers:{authorization:'Bearer test'}}));
 assert.equal((await loaded.json()).memberProfile.email,'verified@example.com');
});

test('club onboarding ensures one D1 club for a new club owner and keeps profile name',async()=>{
 const s=setup();s.user({id:'new-owner-id',email:'new-owner@example.com',email_confirmed_at:'2026-01-01'});
 const headers={authorization:'Bearer test','content-type':'application/json'};
 const first=await s.clubs.POST(new Request('https://test/api/clubs',{method:'POST',headers,body:JSON.stringify({name:'Yeni Dağ Kulübü',ensureExisting:true})}));
 assert.equal(first.status,201,await first.clone().text());
 const created=(await first.json()).club;
 const second=await s.clubs.POST(new Request('https://test/api/clubs',{method:'POST',headers,body:JSON.stringify({name:'Yeni Dağ Kulübü',ensureExisting:true})}));
 assert.equal(second.status,200);
 const repeated=await second.json();assert.equal(repeated.existing,true);assert.equal(repeated.club.id,created.id);
 const access=await s.server.getClubAccess(new Request('https://test/api/club-access',{headers:{authorization:'Bearer test'}}));
 assert.equal(access.role,'owner');assert.equal(access.clubId,created.id);
 const profile=s.sqlite.prepare('SELECT name,email FROM club_profiles WHERE id=?').get(created.id);
 assert.equal(profile.name,'Yeni Dağ Kulübü');assert.equal(profile.email,'new-owner@example.com');
});

test('pending and rejected approval records block data APIs until approved',async()=>{
 const s=setup();const headers={authorization:'Bearer test'};
 for(const status of ['pending','rejected']){
  s.user({id:`${status}-id`,email:`${status}@example.com`,approval_status:status});
  const blocked=await s.events.GET(new Request('https://test/api/events',{headers}));
  assert.equal(blocked.status,403,`${status} ${blocked.status}`);
 }
 s.user({id:'approved-id',email:'approved@example.com',approval_status:'approved'});
 const allowed=await s.events.GET(new Request('https://test/api/events',{headers}));
 assert.equal(allowed.status,200,await allowed.clone().text());
});

test('a verified phone number grants access while admin approval is still pending',async()=>{
 const s=setup();const headers={authorization:'Bearer test'};const now=Date.now();
 s.sqlite.prepare("INSERT INTO phone_verifications (user_id,phone,status,attempts,last_sent_at,verified_at,updated_at) VALUES (?,?, 'verified',0,0,?,?)").run('phone-user-id','+905321234567',now,now);
 s.user({id:'phone-user-id',email:'phone@example.com',approval_status:'pending'});
 const response=await s.events.GET(new Request('https://test/api/events',{headers}));
 assert.equal(response.status,200,await response.clone().text());
 const profile=await s.memberProfile.GET(new Request('https://test/api/member-profile',{headers}));
 assert.equal(profile.status,200,await profile.clone().text());
});
