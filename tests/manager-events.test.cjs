const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');

function loadEventsRoute(role='owner'){
  const queries=[];
  const rows=[
    {id:42,club_id:'club-a',payload_json:JSON.stringify({name:'Pazar yürüyüşü',published:true})},
    {id:-1794409337545,club_id:'club-a',payload_json:JSON.stringify({name:'Yeni yürüyüş',point:'Kişisel rota',published:true})},
  ];
  const db={prepare(sql){return{bind(...values){queries.push({sql,values});return{all:async()=>({results:rows})}}}}};
  const cache={};
  const load=file=>{
    if(cache[file])return cache[file];
    const module={exports:{}};
    const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    vm.runInNewContext(compiled,{module,exports:module.exports,require(name){
      if(name.endsWith('server-identity'))return{getIdentity:async()=>({id:'manager-1',email:'manager@example.com'}),identityFailure:error=>Response.json({error:error.message},{status:error.status||503}),IdentityError:class IdentityError extends Error{}};
      if(name.endsWith('club-access-server'))return{getClubAccess:async request=>{assert.equal(request.headers.get('x-connecttrail-club-id'),'club-a');return{role,clubId:'club-a',db}},clubAccessFailure:error=>Response.json({error:error.message},{status:error.status||503}),ClubAccessError:class ClubAccessError extends Error{constructor(message,status){super(message);this.status=status}}};
      if(name.endsWith('event-access'))return load('app/event-access.ts');
      if(name.endsWith('past-event-archive'))return{archivePastEvent:event=>event,istanbulToday:()=> '2026-11-11'};
      if(name.endsWith('live-retention'))return{applyEventRetentionOnComplete:async()=>{}};
      if(name.endsWith('rate-limit'))return{allowRequestShared:async()=>true,clientIp:()=> 'test'};
      if(name==='cloudflare:workers')return{env:{DB:db}};
      throw new Error(`Unexpected import ${name}`);
    },Request,Response,URL,Date,AbortSignal,fetch});
    cache[file]=module.exports;
    return module.exports;
  };
  return{api:load('app/api/events/route.ts'),queries};
}

test('club event list returns only the selected club events to its manager',async()=>{
  const {api,queries}=loadEventsRoute();
  const request=new Request('https://connecttrail.example/api/events?scope=manager-events',{headers:{authorization:'Bearer valid','x-connecttrail-club-id':'club-a'}});
  const response=await api.GET(request);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),[{name:'Pazar yürüyüşü',published:true,id:42,clubId:'club-a'}]);
  assert.match(queries[0].sql,/where club_id=\? and id>0/i);
  assert.deepEqual(queries[0].values,['club-a']);
});

test('regular members cannot use the club event management list',async()=>{
  const {api}=loadEventsRoute('member');
  const request=new Request('https://connecttrail.example/api/events?scope=manager-events',{headers:{authorization:'Bearer valid','x-connecttrail-club-id':'club-a'}});
  const response=await api.GET(request);
  assert.equal(response.status,403);
});
