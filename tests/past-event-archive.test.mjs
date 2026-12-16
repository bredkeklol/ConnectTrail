import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../app/past-event-archive.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {archivePastEvent,istanbulToday}=await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

test('archives an expired published event without inventing a completed walk',()=>{
  const event={id:3,rawDate:'2026-10-07',published:true,routePoints:[[1,2]]};
  const archived=archivePastEvent(event,'2026-10-08','2026-10-08T12:00:00.000Z');
  assert.equal(archived.published,false);
  assert.equal(archived.archivedAt,'2026-10-08T12:00:00.000Z');
  assert.equal(archived.completedAt,undefined);
  assert.deepEqual(archived.routePoints,event.routePoints);
  assert.equal(event.published,true);
});

test('leaves current and future events untouched in Istanbul local date',()=>{
  assert.equal(istanbulToday(new Date('2026-10-07T22:00:00Z')),'2026-10-08');
  for(const rawDate of ['2026-10-08','2026-10-09']){
    const event={rawDate,published:true};
    assert.equal(archivePastEvent(event,'2026-10-08','now'),event);
  }
});
