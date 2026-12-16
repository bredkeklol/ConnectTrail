export function matchingLiveStats<T extends {eventId:number}>(stats:T|null,eventId:number|undefined):T|null {
  return stats && typeof eventId === "number" && stats.eventId === eventId ? stats : null;
}
