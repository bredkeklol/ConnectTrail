import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../app/participant-live-activation.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {findParticipantLiveEvent}=module.exports;
test('an approved attendee is directed to the live hike after the guide starts it',()=>{
  const event={id:82,published:true,liveStartedAt:'2026-11-03T08:00:00.000Z',leadGuide:'Rehber'};
  assert.equal(findParticipantLiveEvent([event],[{eventId:82,status:'joining',approved:1}],'Katılımcı'),event);
});
test('pending or declined attendance does not start participant tracking',()=>{
  const event={id:82,published:true,liveStartedAt:'2026-11-03T08:00:00.000Z',leadGuide:'Rehber'};
  assert.equal(findParticipantLiveEvent([event],[{eventId:82,status:'joining',approved:0}],'Katılımcı'),null);
  assert.equal(findParticipantLiveEvent([event],[{eventId:82,status:'joining',approved:'0'}],'Katılımcı'),null);
  assert.equal(findParticipantLiveEvent([event],[{eventId:82,status:'not-joining',approved:1}],'Katılımcı'),null);
});
test('an assigned guide can enter the live walk without an attendance response',()=>{
  const event={id:82,published:true,liveStartedAt:'2026-11-03T08:00:00.000Z',leadGuide:'A different display label',sweepGuideUserId:'guide-user-id'};
  assert.equal(findParticipantLiveEvent([event],[],'Rehber adı','guide-user-id'),event);
});
test('only published, non-archived live events activate tracking',()=>{
  const attendance=[{eventId:82,status:'joining',approved:1}];
  assert.equal(findParticipantLiveEvent([{id:82,published:false,liveStartedAt:'now'}],attendance,'Katılımcı'),null);
  assert.equal(findParticipantLiveEvent([{id:82,published:true,completedAt:'now',liveStartedAt:'now'}],attendance,'Katılımcı'),null);
});
