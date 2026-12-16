import {clearLiveWalkState} from './live-walk-cleanup';

type Store={getItem(key:string):string|null;removeItem(key:string):void};
type EventState={id?:unknown;rawDate?:unknown;published?:unknown;cancelledAt?:unknown;completedAt?:unknown};

export function recoverStaleLiveState(store:Store,today:string){
  const activeId=Number(store.getItem('patikayolcusu-active-event-id'));
  const selectedId=Number(store.getItem('patikayolcusu-selected-live-event-id'));
  const active=store.getItem('patikayolcusu-walk-active')==='true';
  const cameraReturn=Boolean(store.getItem('patikayolcusu-live-camera-return-at'));
  let events:EventState[]=[];
  try{const value=JSON.parse(store.getItem('patikayolcusu-events')||'[]');if(Array.isArray(value))events=value}catch{}
  const usable=(id:number)=>events.some(event=>event?.id===id&&event.published===true&&!event.cancelledAt&&!event.completedAt&&typeof event.rawDate==='string'&&event.rawDate>=today);
  const staleActive=active&&!usable(activeId);
  const staleSelected=cameraReturn&&!usable(selectedId);
  if(staleActive)clearLiveWalkState(store,true);
  if(staleSelected){try{store.removeItem('patikayolcusu-live-camera-return-at')}catch{}}
  if((staleActive||staleSelected)&&!usable(selectedId)){try{store.removeItem('patikayolcusu-selected-live-event-id')}catch{}}
  return staleActive||staleSelected;
}
