import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['app/club-profile-merge.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {mergeClubProfile}=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('empty server fields cannot erase an older local club profile',()=>{
  const local={name:'Dağcılık Kulübü',managerName:'Kayhan Kopar',description:'Yürüyüş kulübü',phone:'+90 5551234567',phoneNational:'5551234567',country:'Türkiye'};
  const server={name:'Dağcılık Kulübü',managerName:'',description:'',phone:'',country:''};
  const merged=mergeClubProfile(local,server);
  assert.equal(merged.managerName,'Kayhan Kopar');
  assert.equal(merged.description,'Yürüyüş kulübü');
  assert.equal(merged.phone,'+90 5551234567');
  assert.equal(merged.country,'Türkiye');
});

test('a newer confirmed server edit may intentionally clear a field',()=>{
  const local={name:'Kulüp',description:'Eski',phone:'+90 5551234567',phoneNational:'5551234567',updatedAt:'2026-10-12T12:00:00Z'};
  const server={name:'Kulüp',description:'',phone:'',updatedAt:'2026-10-13T12:00:00Z'};
  const merged=mergeClubProfile(local,server);
  assert.equal(merged.description,'');
  assert.equal(merged.phoneNational,'');
});
