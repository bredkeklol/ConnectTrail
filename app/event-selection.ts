type EventSelectionIdentity={id:number;title:string};

export function resolveParticipantEvent<T extends EventSelectionIdentity>(events:T[],selectedEventId:number|null,selectedTitle:string|null):T|undefined{
  if(selectedEventId!==null)return events.find(event=>event.id===selectedEventId);
  return events.find(event=>event.title===selectedTitle);
}
