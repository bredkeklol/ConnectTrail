export type LiveGuideWalker={userId:string;name:string;updatedAt:number};

export function findLiveGuideWalker<T extends LiveGuideWalker>(walkers:T[],leadGuideUserId:string|undefined,leadGuideName:string,now=Date.now(),staleAfterMs=45_000):T|undefined{
  const cutoff=now-staleAfterMs;
  const expectedName=leadGuideName.trim().toLocaleLowerCase("tr-TR");
  return walkers.find(walker=>walker.updatedAt>=cutoff&&(leadGuideUserId?walker.userId===leadGuideUserId:walker.name.trim().toLocaleLowerCase("tr-TR")===expectedName));
}

export function guideWalkerIsLive(walkers:LiveGuideWalker[],leadGuideUserId:string|undefined,leadGuideName:string,now=Date.now(),staleAfterMs=45_000){
  return Boolean(findLiveGuideWalker(walkers,leadGuideUserId,leadGuideName,now,staleAfterMs));
}

/** Legacy events may have a guide name but no linked account id. Only use the profile name as a fallback in that case. */
export function isAssignedSweepGuide(sweepGuideUserId:string|undefined,sweepGuideName:string,identityUserId:string,ownGuideName:string|undefined){
  if(sweepGuideUserId)return sweepGuideUserId===identityUserId;
  const normalize=(value:string)=>value.trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR");
  return Boolean(sweepGuideName&&ownGuideName&&normalize(sweepGuideName)===normalize(ownGuideName));
}

export type LiveMarkerPoint={left:number;top:number};
export type PositionedLiveWalker={userId:string;position:LiveMarkerPoint};

/** Keep every marker on its actual GPS position, including when several walkers overlap. */
export function liveWalkerDisplayPositions<T extends PositionedLiveWalker>(walkers:T[]):Array<T&{displayPosition:LiveMarkerPoint}>{
  return walkers.map(walker=>({...walker,displayPosition:walker.position}));
}

export function selectLiveRouteForViewer<T>(options:{plannedRoute:T[];guideRoute:T[];ownRoute:T[];isAssignedGuide:boolean;soloWalk:boolean}):T[]{
  const {plannedRoute,guideRoute,ownRoute,isAssignedGuide,soloWalk}=options;
  if(plannedRoute.length>1)return plannedRoute;
  if(soloWalk)return ownRoute.length>1?ownRoute:[];
  if(isAssignedGuide)return guideRoute.length>1?guideRoute:ownRoute.length>1?ownRoute:[];
  return guideRoute.length>1?guideRoute:[];
}
