type Store={getItem(key:string):string|null};
type LiveEvent={id?:unknown;rawDate?:unknown;published?:unknown;cancelledAt?:unknown;completedAt?:unknown};

export const LIVE_SCREEN_OPEN_KEY="connecttrail-live-screen-open";
export const LIVE_SCREEN_DISMISSED_EVENT_KEY="connecttrail-live-screen-dismissed-event-id";

export function shouldResumeLiveScreen(store:Store,today:string):boolean{
  const active=store.getItem("patikayolcusu-walk-active")==="true";
  if(!active&&store.getItem(LIVE_SCREEN_OPEN_KEY)!=="true")return false;
  const activeId=Number(store.getItem("patikayolcusu-active-event-id"));
  const selectedId=Number(store.getItem("patikayolcusu-selected-live-event-id"));
  const id=active&&Number.isSafeInteger(activeId)&&activeId!==0?activeId:selectedId;
  if(!Number.isSafeInteger(id)||id===0)return false;
  if(Number(store.getItem(LIVE_SCREEN_DISMISSED_EVENT_KEY))===id)return false;
  try{
    const events=JSON.parse(store.getItem("patikayolcusu-events")||"[]") as LiveEvent[];
    return Array.isArray(events)&&events.some(event=>event?.id===id&&event.published===true&&!event.cancelledAt&&!event.completedAt&&typeof event.rawDate==="string"&&event.rawDate>=today);
  }catch{return false}
}
