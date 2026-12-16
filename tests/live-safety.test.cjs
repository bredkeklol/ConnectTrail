const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync('app/live-safety.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const compiledModule={exports:{}};
vm.runInNewContext(compiled,{module:compiledModule,exports:compiledModule.exports});
const {guideWalkerIsLive,findLiveGuideWalker,liveWalkerDisplayPositions,selectLiveRouteForViewer,isAssignedSweepGuide}=compiledModule.exports;

test('live guide check prefers the assigned account id and rejects another person using the same display name',()=>{
  const walkers=[{userId:'participant-1',name:'Ana Rehber',updatedAt:99_000}];
  assert.equal(guideWalkerIsLive(walkers,'guide-1','Ana Rehber',100_000),false);
  assert.equal(guideWalkerIsLive([{...walkers[0],userId:'guide-1'}],'guide-1','Changed display name',100_000),true);
});

test('legacy events match guide names without case sensitivity and ignore stale positions',()=>{
  assert.equal(guideWalkerIsLive([{userId:'guide-1',name:'KAYHAN KOPAR',updatedAt:99_000}],undefined,'Kayhan Kopar',100_000),true);
  assert.equal(guideWalkerIsLive([{userId:'guide-1',name:'Kayhan Kopar',updatedAt:54_999}],undefined,'Kayhan Kopar',100_000),false);
});

test('participant activation resolves the assigned guide by account id and allows the API freshness window',()=>{
  const walkers=[{userId:'guide-1',name:'Different local label',updatedAt:30_000}];
  assert.equal(findLiveGuideWalker(walkers,'guide-1','Ana Rehber',100_000,120_000),walkers[0]);
  assert.equal(findLiveGuideWalker(walkers,'other-guide','Ana Rehber',100_000,120_000),undefined);
});

test('legacy sweep assignments without account ids authorize the matching guide profile name',()=>{
  assert.equal(isAssignedSweepGuide(undefined,'Efe Kopar','sweep-1','  EFE   KOPAR '),true);
  assert.equal(isAssignedSweepGuide(undefined,'Efe Kopar','other-1','Başka Rehber'),false);
  assert.equal(isAssignedSweepGuide('sweep-1','Efe Kopar','other-1','Efe Kopar'),false);
  assert.equal(isAssignedSweepGuide('sweep-1','Changed label','sweep-1','Any profile name'),true);
});

test('overlapping live GPS markers stay on their own unmodified coordinates',()=>{
  const walkers=[
    {userId:'a',position:{left:100,top:100}},
    {userId:'b',position:{left:100,top:100}},
    {userId:'c',position:{left:300,top:300}},
  ];
  const result=liveWalkerDisplayPositions(walkers);
  assert.equal(result.length,3);
  assert.deepEqual(result.find(item=>item.userId==='a').displayPosition,{left:100,top:100});
  assert.deepEqual(result.find(item=>item.userId==='b').displayPosition,{left:100,top:100});
  assert.deepEqual(result.find(item=>item.userId==='c').displayPosition,{left:300,top:300});
});

test('participants and sweep use the shared guide track, never their own recording as the event route',()=>{
  const planned=[{lat:1,lon:1},{lat:2,lon:2}],guide=[{lat:3,lon:3},{lat:4,lon:4}],own=[{lat:5,lon:5},{lat:6,lon:6}];
  assert.deepEqual(selectLiveRouteForViewer({plannedRoute:[],guideRoute:guide,ownRoute:own,isAssignedGuide:false,soloWalk:false}),guide);
  assert.deepEqual(selectLiveRouteForViewer({plannedRoute:[],guideRoute:guide,ownRoute:own,isAssignedGuide:true,soloWalk:false}),guide);
  assert.deepEqual(selectLiveRouteForViewer({plannedRoute:planned,guideRoute:guide,ownRoute:own,isAssignedGuide:false,soloWalk:false}),planned);
  assert.equal(selectLiveRouteForViewer({plannedRoute:[],guideRoute:[],ownRoute:own,isAssignedGuide:false,soloWalk:false}).length,0);
  assert.deepEqual(selectLiveRouteForViewer({plannedRoute:[],guideRoute:[],ownRoute:own,isAssignedGuide:false,soloWalk:true}),own);
});
