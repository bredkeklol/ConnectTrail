export function istanbulToday(now:Date){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const value=(type:string)=>parts.find(part=>part.type===type)?.value||'';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function archivePastEvent<T extends {rawDate?:unknown;published?:unknown;cancelledAt?:unknown;completedAt?:unknown}>(event:T,today:string,now:string):T{
  if(event.published!==true||typeof event.rawDate!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(event.rawDate)||event.rawDate>=today||event.cancelledAt||event.completedAt)return event;
  return {...event,published:false,archivedAt:now};
}
