import test from "node:test";
import assert from "node:assert/strict";
import {MAX_OFFLINE_TILES, offlineTilesForSelection, planOfflineRouteSatelliteDownload} from "../app/offline-maps.ts";

function routeBetween(start, end, steps=32){
  return Array.from({length:steps+1},(_,index)=>({
    lat:start.lat+(end.lat-start.lat)*index/steps,
    lon:start.lon+(end.lon-start.lon)*index/steps,
  }));
}

test("16 km route downloads satellite tiles at z14-z17 within the 12,000 tile limit",()=>{
  const route=routeBetween({lat:41,lon:29},{lat:41,lon:29+0.16});
  const plan=planOfflineRouteSatelliteDownload(route);
  assert.ok(plan);
  assert.equal(plan.minZoom,14);
  assert.equal(plan.maxZoom,17);
  const expected=offlineTilesForSelection({style:"satellite",minZoom:14,maxZoom:17,points:route,bufferMeters:2000});
  assert.equal(plan.tileCount,expected.length);
  assert.ok(plan.tileCount>0);
  assert.ok(plan.tileCount<=MAX_OFFLINE_TILES);
});

test("long route lowers the highest zoom to stay under the tile limit",()=>{
  const plan=planOfflineRouteSatelliteDownload([{lat:70,lon:0},{lat:70,lon:4}]);
  assert.ok(plan);
  assert.equal(plan.minZoom,14);
  assert.ok(plan.maxZoom>=14&&plan.maxZoom<17);
  assert.ok(plan.tileCount<=MAX_OFFLINE_TILES);
});

test("download plan requires at least two valid route points",()=>{
  assert.equal(planOfflineRouteSatelliteDownload([]),null);
  assert.equal(planOfflineRouteSatelliteDownload([{lat:41,lon:29}]),null);
  assert.equal(planOfflineRouteSatelliteDownload([{lat:Number.NaN,lon:29},{lat:41,lon:29}]),null);
});
