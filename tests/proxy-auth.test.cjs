const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');

function load(file,upstreamCalls){
 const module={exports:{}};
 let IdentityError;
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  module,exports:module.exports,Request,Response,URL,Headers,AbortSignal,console,process,
  require(name){
   if(name==='next/server')return{NextResponse:{json:(body,init)=>Response.json(body,init)}};
   if(name.endsWith('server-identity')){
    IdentityError=class IdentityError extends Error{constructor(message,status=401){super(message);this.status=status}};
    return{
     IdentityError,
     getIdentity:async()=>{throw new IdentityError('Lütfen ConnectTrail hesabınıza giriş yapın.',401)},
     identityFailure:error=>Response.json({error:error.message},{status:error instanceof IdentityError?error.status:503}),
    };
   }
   if(name.endsWith('rate-limit'))return load('app/rate-limit.ts',upstreamCalls);
   if(name.endsWith('terrain-elevation'))return{enrichTerrainElevation:async points=>points};
   if(name==='cloudflare:workers')return{env:{MAPBOX_ACCESS_TOKEN:'test-token'}};
   throw new Error(name);
  },
  fetch:async()=>{upstreamCalls.count++;return new Response('unexpected',{status:200})},
 });
 return module.exports;
}

test('external service proxies reject unauthenticated callers before contacting upstream',async()=>{
 const calls={count:0};
 const walking=load('app/api/walking-route/route.ts',calls);
 const walkingResponse=await walking.POST(new Request('https://app.example/api/walking-route',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({points:[{lat:41,lon:29},{lat:41.01,lon:29.01}]})}));
 assert.equal(walkingResponse.status,401);
 const mapTile=load('app/api/map-tile/route.ts',calls);
 const tileResponse=await mapTile.GET(new Request('https://app.example/api/map-tile?z=10&x=1&y=1'));
 assert.equal(tileResponse.status,401);
 assert.equal(calls.count,0);
});
