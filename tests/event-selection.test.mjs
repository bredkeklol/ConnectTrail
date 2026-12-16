import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../app/event-selection.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {resolveParticipantEvent}=module.exports;

test('event detail selection uses event id when titles repeat',()=>{
  const events=[{id:101,title:'Hafta Sonu Yürüyüşü'},{id:102,title:'Hafta Sonu Yürüyüşü'}];
  assert.equal(resolveParticipantEvent(events,102,'Hafta Sonu Yürüyüşü'),events[1]);
});

test('legacy title selection still opens an event when there is no event id',()=>{
  const event={id:101,title:'Hafta Sonu Yürüyüşü'};
  assert.equal(resolveParticipantEvent([event],null,event.title),event);
});

test('a stale event id never opens a different event with the same title',()=>{
  const event={id:101,title:'Hafta Sonu Yürüyüşü'};
  assert.equal(resolveParticipantEvent([event],999,event.title),undefined);
});
