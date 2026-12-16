import test from 'node:test';
import assert from 'node:assert/strict';
import {clearLiveWalkState,liveWalkStateKeys} from '../app/live-walk-cleanup.ts';

test('closing a walk clears active flags even if an unrelated remove fails',()=>{
  const data=new Map(liveWalkStateKeys.map(key=>[key,'active']));
  const storage={removeItem(key){if(key==='patikayolcusu-route-started-at')throw new Error('storage error');data.delete(key)}};
  assert.equal(clearLiveWalkState(storage),false);
  assert.equal(data.has('patikayolcusu-walk-active'),false);
  assert.equal(data.has('patikayolcusu-active-event-id'),false);
  assert.equal(data.has('patikayolcusu-live-walk-stats'),false);
});

test('failed report save keeps GPS data for recovery while closing active state',()=>{
  const data=new Map(liveWalkStateKeys.map(key=>[key,'active']));
  assert.equal(clearLiveWalkState({removeItem:key=>data.delete(key)},true),true);
  assert.equal(data.has('patikayolcusu-walk-active'),false);
  assert.equal(data.has('patikayolcusu-live-walk-stats'),true);
});
