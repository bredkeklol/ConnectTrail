export type LiveElevationSnapshot={elevationProfile:number[];elevationGainM:number;minElevationM:number;maxElevationM:number};
export const liveElevationFromPoint=(previous:LiveElevationSnapshot,point:{ele?:number},addPoint:boolean,segmentMeters:number,accuracy:number,verticalAccuracy?:number|null)=>{
  const old=previous.elevationProfile||[];
  const altitude=typeof point.ele==="number"&&Number.isFinite(point.ele)?Math.round(point.ele):null;
  if(!addPoint||accuracy>40||(verticalAccuracy!==undefined&&verticalAccuracy!==null&&verticalAccuracy>25)||altitude===null||altitude< -500||altitude>9000)return {elevationProfile:old,elevationGainM:previous.elevationGainM,minElevationM:previous.minElevationM,maxElevationM:previous.maxElevationM};
  const last=old.at(-1);
  const difference=typeof last==="number"?altitude-last:0;
  // A few metres of GPS drift should not count as a climb; large jumps are also discarded.
  if(typeof last==="number"&&(Math.abs(difference)<4||Math.abs(difference)>Math.min(35,Math.max(10,segmentMeters*.55+5))))return {elevationProfile:old,elevationGainM:previous.elevationGainM,minElevationM:previous.minElevationM,maxElevationM:previous.maxElevationM};
  const elevationProfile=[...old,altitude].slice(-5000);
  return {elevationProfile,elevationGainM:previous.elevationGainM+Math.max(0,difference),minElevationM:old.length?Math.min(previous.minElevationM,altitude):altitude,maxElevationM:old.length?Math.max(previous.maxElevationM,altitude):altitude};
};

export function formatLiveElapsedTime(startedAt:number,now:number){
  const seconds=startedAt>0?Math.max(0,Math.floor((now-startedAt)/1000)):0;
  return `${String(Math.floor(seconds/3600)).padStart(2,"0")}:${String(Math.floor((seconds%3600)/60)).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;
}
