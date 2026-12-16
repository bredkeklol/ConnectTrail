const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync('app/live-settings.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const compiledModule={exports:{}};
vm.runInNewContext(compiled,{module:compiledModule,exports:compiledModule.exports});
const {normalizeLiveSettings,isOffRoute}=compiledModule.exports;

test('live settings accept 5, 10, 15 and 20 and safely default invalid or missing values',()=>{
  assert.deepEqual(JSON.parse(JSON.stringify(normalizeLiveSettings({offRouteLimit:5,dataSendInterval:15}))),{offRouteLimit:5,dataSendInterval:15});
  assert.deepEqual(JSON.parse(JSON.stringify(normalizeLiveSettings({offRouteLimit:25,dataSendInterval:40}))),{offRouteLimit:20,dataSendInterval:5});
  assert.deepEqual(JSON.parse(JSON.stringify(normalizeLiveSettings(null))),{offRouteLimit:20,dataSendInterval:5});
});

test('route warning honors the guide threshold and suppresses inaccurate GPS samples',()=>{
  assert.equal(isOffRoute(16,4,15),true);
  assert.equal(isOffRoute(15,4,15),false);
  assert.equal(isOffRoute(100,81,15),false);
});
