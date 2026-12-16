import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../app/stale-live-state.ts',import.meta.url),'utf8').replace("import {clearLiveWalkState} from './live-walk-cleanup';",'');
const cleanup=readFileSync(new URL('../app/live-walk-cleanup.ts',import.meta.url),'utf8');
const js=ts.transpileModule(`${cleanup}\n${source}`,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {recoverStaleLiveState}=await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const store=entries=>{const values=new Map(Object.entries(entries));return{getItem:key=>values.get(key)??null,removeItem:key=>values.delete(key),has:key=>values.has(key)}};

test('removes an expired walk and camera return while preserving GPS points',()=>{
  const storage=store({'patikayolcusu-active-event-id':'1','patikayolcusu-selected-live-event-id':'1','patikayolcusu-walk-active':'true','patikayolcusu-live-camera-return-at':'123','patikayolcusu-live-walk-stats':'GPS','patikayolcusu-events':JSON.stringify([{id:1,published:true,rawDate:'2026-10-07'}])});
  assert.equal(recoverStaleLiveState(storage,'2026-10-08'),true);
  assert.equal(storage.has('patikayolcusu-walk-active'),false);
  assert.equal(storage.has('patikayolcusu-live-camera-return-at'),false);
  assert.equal(storage.getItem('patikayolcusu-live-walk-stats'),'GPS');
});

test('keeps a current active event untouched',()=>{
  const storage=store({'patikayolcusu-active-event-id':'2','patikayolcusu-walk-active':'true','patikayolcusu-events':JSON.stringify([{id:2,published:true,rawDate:'2026-10-08'}])});
  assert.equal(recoverStaleLiveState(storage,'2026-10-08'),false);
  assert.equal(storage.getItem('patikayolcusu-walk-active'),'true');
});
