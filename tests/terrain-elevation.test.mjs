import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {enrichTerrainElevation} from '../app/terrain-elevation.ts';

function terrainTile(elevation){
  const encoded=elevation+32768;
  const row=Buffer.alloc(1+256*3);
  for(let x=0;x<256;x++){
    row[1+x*3]=Math.floor(encoded/256);
    row[2+x*3]=encoded%256;
  }
  const data=Buffer.concat(Array.from({length:256},()=>row));
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(256,0);ihdr.writeUInt32BE(256,4);ihdr[8]=8;ihdr[9]=2;
  const chunk=(name,body)=>Buffer.concat([Buffer.from([(body.length>>>24)&255,(body.length>>>16)&255,(body.length>>>8)&255,body.length&255]),Buffer.from(name),body,Buffer.alloc(4)]);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(data)),chunk('IEND',Buffer.alloc(0))]);
}

test('provides route elevation from public terrain tiles without a Mapbox token',async()=>{
  const oldFetch=globalThis.fetch;
  const tile=terrainTile(385);
  let requests=0;
  globalThis.fetch=async url=>{
    assert.match(String(url),/^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/12\//);
    requests++;
    return new Response(tile,{status:200});
  };
  try{
    const points=[{lon:29,lat:41},{lon:29.00001,lat:41.00001},{lon:29.00002,lat:41.00002}];
    const result=await enrichTerrainElevation(points);
    assert.deepEqual(result.map(point=>point.ele),[385,385,385]);
    assert.equal(requests,1);
  }finally{globalThis.fetch=oldFetch}
});

test('keeps usable elevation samples when one terrain tile fails',async()=>{
  const oldFetch=globalThis.fetch;
  const tile=terrainTile(385);
  globalThis.fetch=async url=>String(url).includes('/2389/')?new Response(null,{status:503}):new Response(tile,{status:200});
  try{
    const points=[{lon:29,lat:41},{lon:30,lat:41},{lon:29.001,lat:41.001}];
    const result=await enrichTerrainElevation(points);
    assert.deepEqual(result.map(point=>point.ele),[385,385,385]);
  }finally{globalThis.fetch=oldFetch}
});

test('retries the alternate public tile endpoint after a failed request',async()=>{
  const oldFetch=globalThis.fetch;
  const tile=terrainTile(120);
  let requests=0;
  globalThis.fetch=async url=>{
    requests++;
    return String(url).startsWith('https://s3.amazonaws.com/')?new Response(null,{status:503}):new Response(tile,{status:200});
  };
  try{
    const result=await enrichTerrainElevation([{lon:29,lat:41},{lon:29.001,lat:41.001}]);
    assert.deepEqual(result.map(point=>point.ele),[120,120]);
    assert.equal(requests,2);
  }finally{globalThis.fetch=oldFetch}
});

test('uses contour elevation for saved route points without relying on tilequery layer metadata',async()=>{
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async url=>{
    const parsed=new URL(url);
    assert.equal(parsed.searchParams.get('layers'),'contour');
    assert.equal(parsed.searchParams.get('limit'),'1');
    return Response.json({features:[{properties:{ele:parsed.pathname.includes('/29,')?100:120}}]});
  };
  try{
    const result=await enrichTerrainElevation([{lon:29,lat:41},{lon:29.1,lat:41.1}],'test-token');
    assert.deepEqual(result.map(point=>point.ele),[100,120]);
  }finally{globalThis.fetch=oldFetch}
});

test('keeps elevation unavailable if terrain lookup fails',async()=>{
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response(null,{status:503});
  const points=[{lon:29,lat:41},{lon:29.1,lat:41.1}];
  try{assert.deepEqual(await enrichTerrainElevation(points,'test-token'),points)}finally{globalThis.fetch=oldFetch}
});
