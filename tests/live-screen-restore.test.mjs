import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../app/live-screen-restore.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {LIVE_SCREEN_DISMISSED_EVENT_KEY,LIVE_SCREEN_OPEN_KEY,shouldResumeLiveScreen}=module.exports;
const event={id:42,rawDate:'2026-10-12',published:true,responses:[]};
const store=(items)=>({getItem:key=>items[key]??null});
const data={
 [LIVE_SCREEN_OPEN_KEY]:'true',
 'patikayolcusu-selected-live-event-id':'42',
 'patikayolcusu-events':JSON.stringify([event]),
};
test('returning from another app reopens the selected live route',()=>{
 assert.equal(shouldResumeLiveScreen(store(data),'2026-10-12'),true);
 assert.equal(shouldResumeLiveScreen(store({...data,[LIVE_SCREEN_OPEN_KEY]:null}),'2026-10-12'),false);
});
test('active walk is restored even after an older version without the live marker',()=>{
 assert.equal(shouldResumeLiveScreen(store({...data,[LIVE_SCREEN_OPEN_KEY]:null,'patikayolcusu-walk-active':'true','patikayolcusu-active-event-id':'42'}),'2026-10-12'),true);
});
test('a participant who returns to the menu stays there until reopening the live map',()=>{
 assert.equal(shouldResumeLiveScreen(store({...data,'patikayolcusu-walk-active':'true','patikayolcusu-active-event-id':'42',[LIVE_SCREEN_DISMISSED_EVENT_KEY]:'42'}),'2026-10-12'),false);
 assert.equal(shouldResumeLiveScreen(store({...data,[LIVE_SCREEN_DISMISSED_EVENT_KEY]:'41'}),'2026-10-12'),true);
});
test('completed or old events cannot unexpectedly reopen the live screen',()=>{
 assert.equal(shouldResumeLiveScreen(store(data),'2026-10-13'),false);
 assert.equal(shouldResumeLiveScreen(store({...data,'patikayolcusu-events':JSON.stringify([{...event,completedAt:'now'}])}),'2026-10-12'),false);
 assert.equal(shouldResumeLiveScreen(store({...data,'patikayolcusu-selected-live-event-id':null}),'2026-10-12'),false);
});
