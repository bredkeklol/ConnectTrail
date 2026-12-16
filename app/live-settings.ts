export const LIVE_INTERVAL_CHOICES=[5,10,15,20] as const;
export type LiveInterval=typeof LIVE_INTERVAL_CHOICES[number];
export type LiveSettings={offRouteLimit:LiveInterval;dataSendInterval:LiveInterval};

export const DEFAULT_LIVE_SETTINGS:LiveSettings={offRouteLimit:20,dataSendInterval:5};

export function normalizeLiveSettings(value:unknown):LiveSettings{
  const input=value&&typeof value==="object"?value as Record<string,unknown>:{};
  const valid=(candidate:unknown):candidate is LiveInterval=>LIVE_INTERVAL_CHOICES.some(value=>value===candidate);
  return {
    offRouteLimit:valid(input.offRouteLimit)?input.offRouteLimit:DEFAULT_LIVE_SETTINGS.offRouteLimit,
    dataSendInterval:valid(input.dataSendInterval)?input.dataSendInterval:DEFAULT_LIVE_SETTINGS.dataSendInterval,
  };
}

export function isOffRoute(distanceM:number,accuracyM:number,limitM:number){
  return Number.isFinite(distanceM)&&Number.isFinite(accuracyM)&&accuracyM<=80&&distanceM>limitM;
}
