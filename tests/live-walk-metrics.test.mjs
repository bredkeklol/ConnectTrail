import test from 'node:test';
import assert from 'node:assert/strict';
import {formatLiveElapsedTime,liveElevationFromPoint} from '../app/live-walk-metrics.ts';

test('live clock includes seconds and catches up after the screen resumes',()=>{
  const startedAt=1_000_000;
  assert.equal(formatLiveElapsedTime(startedAt,startedAt+1_000),'00:00:01');
  assert.equal(formatLiveElapsedTime(startedAt,startedAt+3_723_000),'01:02:03');
  assert.equal(formatLiveElapsedTime(0,startedAt),'00:00:00');
});

test('GPS altitude jitter and implausible jumps do not inflate ascent',()=>{
  let elevation={elevationProfile:[],elevationGainM:0,minElevationM:0,maxElevationM:0};
  for(const altitude of [100,102,99,103,106,108,146,101]){
    elevation=liveElevationFromPoint(elevation,{ele:altitude},true,15,8,12);
  }
  assert.equal(elevation.elevationGainM,6);
  assert.deepEqual(elevation.elevationProfile,[100,106,101]);
  assert.equal(elevation.minElevationM,100);
  assert.equal(elevation.maxElevationM,106);
  assert.deepEqual(liveElevationFromPoint(elevation,{ele:115},true,20,8,60),elevation);
});
