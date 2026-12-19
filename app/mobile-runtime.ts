"use client";
import {appStorage} from './clean-storage';
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import type { BackgroundGeolocationPlugin } from "@capacitor-community/background-geolocation";
import { compactLiveRoutePoints } from "./live-route-buffer";
const BackgroundGeolocation=registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");
export const isConnectTrailNative=()=>Capacitor.isNativePlatform();
const queueKey="connecttrail-background-location-queue";
const queueChunkSize=128;
type QueueMeta={firstChunk:number;lastChunk:number;acknowledgedAt:number};
const queueMetaKey=(kind:"live"|"personal",sessionId:number)=>`${queueKey}:meta:${kind}:${sessionId}`;
const queueChunkKey=(kind:"live"|"personal",sessionId:number,index:number)=>`${queueKey}:chunk:${kind}:${sessionId}:${index}`;
const personalRecordingKey="connecttrail-active-route-recording-v1";
type PersonalRecordingSnapshot={points?:Array<{lat:number;lon:number;ele?:number}>;startedAt?:number;paused?:boolean;savedAt?:number;elapsedSeconds?:number;activity?:string};
type TrackingTarget={kind:"live"|"personal";sessionId:number};
let watcherId:string|null=null;
let watcherTarget:TrackingTarget|null=null;
let trackingQueue:Promise<void>=Promise.resolve();
let listenerInstalled=false;
const optionsFor=(kind:"live"|"personal")=>({
  requestPermissions:true,
  stale:false,
  distanceFilter:10,
  backgroundTitle:kind==="personal"?"ConnectTrail rota kaydı":"ConnectTrail canlı yürüyüş",
  backgroundMessage:kind==="personal"?"Ekran kapalıyken yürüyüş rotanız kaydediliyor.":"Ekran kapalıyken canlı konum ve rota kaydediliyor.",
});
export type ConnectTrailBackgroundLocation={kind:"live"|"personal";sessionId:number;latitude:number;longitude:number;accuracy:number;altitude:number|null;speed:number|null;time:number;synced:boolean};
const readQueue=():ConnectTrailBackgroundLocation[]=>{try{const value=JSON.parse(appStorage.getItem(queueKey)||"[]");return Array.isArray(value)?value:[]}catch{return[]}};
const readMeta=(kind:"live"|"personal",sessionId:number):QueueMeta=>{try{const meta=JSON.parse(appStorage.getItem(queueMetaKey(kind,sessionId))||"null") as QueueMeta|null;if(meta&&Number.isInteger(meta.firstChunk)&&Number.isInteger(meta.lastChunk))return meta}catch{}return{firstChunk:0,lastChunk:-1,acknowledgedAt:0}};
const appendQueuedLocation=(item:ConnectTrailBackgroundLocation)=>{const meta=readMeta(item.kind,item.sessionId);let index=meta.lastChunk< meta.firstChunk?meta.firstChunk:meta.lastChunk;let chunk:ConnectTrailBackgroundLocation[]=[];try{chunk=JSON.parse(appStorage.getItem(queueChunkKey(item.kind,item.sessionId,index))||"[]")}catch{}if(chunk.length>=queueChunkSize){index+=1;chunk=[]}chunk.push(item);appStorage.setItem(queueChunkKey(item.kind,item.sessionId,index),JSON.stringify(chunk));appStorage.setItem(queueMetaKey(item.kind,item.sessionId),JSON.stringify({firstChunk:meta.lastChunk<meta.firstChunk?index:meta.firstChunk,lastChunk:index,acknowledgedAt:meta.acknowledgedAt} satisfies QueueMeta))};
const appendPersonalRecordingPoint=(point:{lat:number;lon:number;ele?:number})=>{
  try{
    const active=JSON.parse(appStorage.getItem(personalRecordingKey)||"null") as PersonalRecordingSnapshot|null;
    if(!active?.startedAt||active.paused)return;
    const points=Array.isArray(active.points)?active.points.filter(item=>Boolean(item)&&typeof item==="object"&&Number.isFinite(item.lat)&&Number.isFinite(item.lon)):[];
    const last=points.at(-1);
    if(last&&Math.abs(last.lat-point.lat)<.000002&&Math.abs(last.lon-point.lon)<.000002)return;
    appStorage.setItem(personalRecordingKey,JSON.stringify({...active,points:compactLiveRoutePoints([...points,point]),savedAt:Date.now()}));
  }catch{/* Arka plan kaydı yazılamadı; bir sonraki konumda yeniden denenir. */}
};
export const readConnectTrailBackgroundLocations=(kind:"live"|"personal",sessionId:number)=>{const meta=readMeta(kind,sessionId);const legacy=readQueue().filter(item=>item?.kind===kind&&Number(item?.sessionId)===sessionId&&Number(item.time)>meta.acknowledgedAt);const pending=[...legacy];for(let index=meta.firstChunk;index<=meta.lastChunk;index++){try{const chunk=JSON.parse(appStorage.getItem(queueChunkKey(kind,sessionId,index))||"[]") as ConnectTrailBackgroundLocation[];if(Array.isArray(chunk))pending.push(...chunk.filter(item=>Number(item.time)>meta.acknowledgedAt))}catch{}}return pending.sort((a,b)=>a.time-b.time)};
export const acknowledgeConnectTrailBackgroundLocations=(kind:"live"|"personal",sessionId:number,throughTime:number)=>{if(!Number.isFinite(throughTime))return;const meta=readMeta(kind,sessionId);let first=meta.firstChunk;for(let index=meta.firstChunk;index<=meta.lastChunk;index++){let chunk:ConnectTrailBackgroundLocation[]=[];try{chunk=JSON.parse(appStorage.getItem(queueChunkKey(kind,sessionId,index))||"[]")}catch{}const remaining=chunk.filter(item=>item.time>throughTime);if(!remaining.length){appStorage.removeItem(queueChunkKey(kind,sessionId,index));first=index+1;continue}if(remaining.length!==chunk.length)appStorage.setItem(queueChunkKey(kind,sessionId,index),JSON.stringify(remaining));first=index;break}try{const legacy=readQueue();const remaining=legacy.filter(item=>!(item.kind===kind&&item.sessionId===sessionId&&item.time<=throughTime));if(remaining.length!==legacy.length)appStorage.setItem(queueKey,JSON.stringify(remaining))}catch{}appStorage.setItem(queueMetaKey(kind,sessionId),JSON.stringify({firstChunk:first,lastChunk:Math.max(meta.lastChunk,first-1),acknowledgedAt:Math.max(meta.acknowledgedAt,throughTime)} satisfies QueueMeta))};
const enqueueTrackingTask=(task:()=>Promise<void>)=>{const run=trackingQueue.then(task,task);trackingQueue=run.catch(()=>undefined);return run};
const startTrackingNow=async(sessionId:number,kind:"live"|"personal")=>{
  if(!Capacitor.isNativePlatform())return;
  if(watcherId&&watcherTarget?.kind===kind&&watcherTarget.sessionId===sessionId)return;
  if(watcherId){const previous=watcherId;watcherId=null;watcherTarget=null;await BackgroundGeolocation.removeWatcher({id:previous}).catch(()=>null)}
  const target:TrackingTarget={kind,sessionId};
  const id=await BackgroundGeolocation.addWatcher(optionsFor(kind),(location,error)=>{
    if(error||!location)return;
    try{
      const point={lat:location.latitude,lon:location.longitude,ele:location.altitude??undefined};
      const item:ConnectTrailBackgroundLocation={kind:target.kind,sessionId:target.sessionId,latitude:location.latitude,longitude:location.longitude,accuracy:location.accuracy,altitude:location.altitude,speed:location.speed,time:Number(location.time)||Date.now(),synced:false};
      if(target.kind==="personal")appendPersonalRecordingPoint(point);
      else appendQueuedLocation(item);
      window.dispatchEvent(new CustomEvent("connecttrail-background-location",{detail:item}));
    }catch{/* Konum işlenemedi; sonraki örnekte yeniden denenir. */}
  }).catch(()=>null);
  if(!id)return;
  watcherId=id;watcherTarget=target;
};
const syncStoredBackgroundTracking=()=>{
  try{
    const recording=JSON.parse(appStorage.getItem(personalRecordingKey)||"null") as PersonalRecordingSnapshot|null;
    if(recording?.startedAt&&!recording.paused){void startConnectTrailBackgroundTracking(recording.startedAt,"personal");return}
  }catch{}
  const active=appStorage.getItem("patikayolcusu-walk-active")==="true";
  const eventId=Number(appStorage.getItem("patikayolcusu-active-event-id"));
  if(active&&Number.isSafeInteger(eventId)&&eventId!==0){void startConnectTrailBackgroundTracking(eventId,"live");return}
  void stopConnectTrailBackgroundTracking();
};
export async function requestConnectTrailMobilePermissions(){
  if(!Capacitor.isNativePlatform())return;
  await Geolocation.requestPermissions().catch(()=>null);
  await LocalNotifications.requestPermissions().catch(()=>null);
  const id=await BackgroundGeolocation.addWatcher({...optionsFor("personal"),stale:true,distanceFilter:50},()=>{}).catch(()=>null);
  if(id)await BackgroundGeolocation.removeWatcher({id}).catch(()=>null);
  if(!listenerInstalled){
    listenerInstalled=true;
    const sync=()=>syncStoredBackgroundTracking();
    window.addEventListener("patikayolcusu-walk-state-updated",sync);
    window.addEventListener("storage",sync);
    document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")syncStoredBackgroundTracking()});
  }
  syncStoredBackgroundTracking();
}
export function startConnectTrailBackgroundTracking(sessionId:number,kind:"live"|"personal"="live"):Promise<void>{
  if(!Capacitor.isNativePlatform())return Promise.resolve();
  return enqueueTrackingTask(()=>startTrackingNow(sessionId,kind));
}
export function stopConnectTrailBackgroundTracking():Promise<void>{
  if(!Capacitor.isNativePlatform())return Promise.resolve();
  return enqueueTrackingTask(async()=>{
    if(!watcherId){watcherTarget=null;return}
    const previous=watcherId;watcherId=null;watcherTarget=null;
    await BackgroundGeolocation.removeWatcher({id:previous}).catch(()=>null);
  });
}
export async function saveConnectTrailMedia(file:File,title:string,text:string){if(!Capacitor.isNativePlatform())return false;const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(reader.error);reader.onload=()=>resolve(String(reader.result||"").split(",")[1]||"");reader.readAsDataURL(file)});const saved=await Filesystem.writeFile({path:`ConnectTrail/${file.name}`,data,directory:Directory.Documents,recursive:true});await Share.share({title,text,files:[saved.uri],dialogTitle:"Videoyu kaydet veya paylaş"});return true}
