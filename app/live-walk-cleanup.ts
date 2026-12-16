export const liveWalkStateKeys = [
  'patikayolcusu-active-event-id',
  'patikayolcusu-walk-active',
  'patikayolcusu-route-started-at',
  'patikayolcusu-live-walk-stats',
  'patikayolcusu-live-generated-route',
  'patikayolcusu-live-camera-return-at',
] as const;

// Remove each flag independently: a damaged or full store must not leave the
// recording active just because an earlier operation failed.
export function clearLiveWalkState(storage:{removeItem(key:string):void},retainRouteData=false){
  let cleared=true;
  for(const key of liveWalkStateKeys){
    if(retainRouteData&&(key==='patikayolcusu-live-walk-stats'||key==='patikayolcusu-live-generated-route'))continue;
    try{storage.removeItem(key)}catch{cleared=false}
  }
  return cleared;
}
