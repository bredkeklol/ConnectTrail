import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle=await build({entryPoints:['app/clean-storage.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {readClubProfileSaveResponse}=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('club profile saves require confirmed JSON, never an HTML login page',async()=>{
  for(const status of [200,503]){
    const response=new Response('<!DOCTYPE html><title>Login</title>',{status,headers:{'content-type':'text/html'}});
    await assert.rejects(readClubProfileSaveResponse(response),/giriş veya hata sayfası/);
  }
  await assert.rejects(readClubProfileSaveResponse(Response.json({error:'Oturum doğrulanamadı'},{status:401})),/Oturum doğrulanamadı/);
  await assert.rejects(readClubProfileSaveResponse(Response.json({ok:true})),/doğrulanamadı/);
  assert.equal((await readClubProfileSaveResponse(Response.json({name:'Dağcılık Kulübü'}))).name,'Dağcılık Kulübü');
  await assert.rejects(readClubProfileSaveResponse(Response.json({name:'Dağcılık Kulübü',description:''}),{name:'Dağcılık Kulübü',description:'Parkur yürüyüşleri'}),/tamamı sunucuya kaydedilemedi/);
});
