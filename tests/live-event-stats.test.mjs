import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../app/live-event-stats.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {matchingLiveStats}=module.exports;
test('empty live event and empty stats do not match',()=>{
  assert.equal(matchingLiveStats(null,undefined),null);
  assert.equal(matchingLiveStats(null,42),null);
});
test('only the selected event can supply a live start time',()=>{
  const stats={eventId:42,startedAt:12345,points:[]};
  assert.equal(matchingLiveStats(stats,undefined),null);
  assert.equal(matchingLiveStats(stats,43),null);
  assert.equal(matchingLiveStats(stats,42),stats);
});
