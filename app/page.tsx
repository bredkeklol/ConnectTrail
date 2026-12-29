"use client";
import {appStorage,apiFetch,currentProfileName,readClubProfileSaveResponse,activeClubId,clearUserLocalData,flushQueuedRouteWrites} from './clean-storage';
import {preserveLocalEventCompletion} from './event-completion-sync';
import {useAccountPhoto} from './use-account-photo';
import {mergeClubProfile} from './club-profile-merge';
import {findParticipantLiveEvent} from "./participant-live-activation";
import {attendanceCheckParticipants,eventParticipantResponses as uniqueEventParticipantResponses,eventStaffRole,isAssignedLeadGuide} from "./event-guide-assignment";
import {buildEventGuideOptions,eventGuideDisplayName,type EventGuideOption} from "./event-guide-options";
import {resolveParticipantEvent} from "./event-selection";
import {istanbulToday} from "./past-event-archive";
import {mergeClubGuideProfiles} from "./club-guide-profiles";
import {resolveArchiveCopyPhotos,resolvePublishedCover} from "./archive-copy-photos";
import {formatLiveElapsedTime,liveElevationFromPoint} from "./live-walk-metrics";
import {clearLiveWalkState} from "./live-walk-cleanup";
import {recoverStaleLiveState} from "./stale-live-state";
import {LIVE_SCREEN_DISMISSED_EVENT_KEY,LIVE_SCREEN_OPEN_KEY,shouldResumeLiveScreen} from "./live-screen-restore";
import {matchingLiveStats} from "./live-event-stats";
import {findLiveGuideWalker,liveWalkerDisplayPositions,selectLiveRouteForViewer} from "./live-safety";

import { ClubPasswordForm, ClubAccessPanel, ClubChooser, clubAuthHeaders } from "./club-account-settings";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { City, Country, State } from "country-state-city";
import { SUPABASE_SESSION_KEY, supabaseRecoverySessionFromUrl, type SupabaseSession } from "./supabase-auth";
import { normalizeInternationalMobile } from "./phone-verification";
import { acknowledgeConnectTrailBackgroundLocations, readConnectTrailBackgroundLocations, requestConnectTrailMobilePermissions, saveConnectTrailMedia, startConnectTrailBackgroundTracking, stopConnectTrailBackgroundTracking } from "./mobile-runtime";
import { compactLiveRoutePoints, liveRouteDisplayPoints } from "./live-route-buffer";
import { isOffRoute, LIVE_INTERVAL_CHOICES, normalizeLiveSettings, type LiveInterval, type LiveSettings } from "./live-settings";
import type { RoutePoint } from "./route-types";
import { legalContent } from "./legal-content";
import { normalizeOfflineStyle, offlineTileApiUrl, registerOfflineMapServiceWorker } from "./offline-maps";
import { getOfflineTilesVersion, resolveConnectTrailTileUrl, subscribeOfflineTiles } from "./offline-mbtiles";
import { OfflineRouteProgressBadge, hasOfflineSatelliteMap, useOfflineRouteSatelliteDownload } from "./offline-route-download";
import { createSocialPoster } from "./social-poster";
type PhoneSignupInput={fullName:string;phone?:string;password:string;accountType:"participant"|"club";clubName?:string};

const PHONE_COUNTRY_OPTIONS=(()=>{
  let displayNames:Intl.DisplayNames|null=null;
  try{displayNames=new Intl.DisplayNames(["tr"],{type:"region"})}catch{}
  const rows=Country.getAllCountries().flatMap(country=>{
    const isoCode=String(country.isoCode||"").toUpperCase();
    const dialCode=String(country.phonecode||"").replace(/\D/g,"");
    if(isoCode.length!==2||!dialCode)return [];
    let name=country.name;
    try{name=displayNames?.of(isoCode)||name}catch{}
    const flag=String.fromCodePoint(...[...isoCode].map(char=>127397+char.charCodeAt(0)));
    return [{isoCode,name,dialCode,label:`${flag} +${dialCode} ${name}`}];
  });
  rows.sort((a,b)=>a.isoCode==="TR"?-1:b.isoCode==="TR"?1:a.label.localeCompare(b.label,"tr"));
  return rows;
})();
const phoneCountryFor=(isoCode:string)=>PHONE_COUNTRY_OPTIONS.find(item=>item.isoCode===isoCode)||PHONE_COUNTRY_OPTIONS.find(item=>item.isoCode==="TR")!;
const composeAuthPhone=(isoCode:string,nationalInput:string)=>{
  const raw=nationalInput.trim();
  if(raw.startsWith("+"))return normalizeInternationalMobile(raw);
  const digits=raw.replace(/\D/g,"").replace(/^0+/,"");
  if(!digits)return null;
  const country=phoneCountryFor(isoCode);
  if(country.isoCode==="TR"){
    const national=digits.length===11&&digits.startsWith("0")?digits.slice(1):digits;
    return /^5\d{9}$/.test(national)?`+90${national}`:null;
  }
  const full=`${country.dialCode}${digits}`;
  return digits.length>=4&&full.length>=8&&full.length<=15?`+${full}`:null;
};

type Role = "participant" | "club";
type Language = "tr" | "en";
type Tab = "home" | "events" | "live" | "applications" | "announcements" | "notifications" | "routes" | "profile";
type Announcement = { id: number|string; title: string; message: string; sentAt: string; recipients: number; recipientName?:string; eventId?:number; eventName?:string; kind?:"broadcast"|"announcement"|"approval"|"capacity"|"assignment"|"attendance-invite" };
type Attendance = "joining" | "not-joining" | "thinking";
type MapLayer = "standard" | "satellite" | "terrain" | "offline";
type MapViewMode = "2d" | "3d";
type EventPhoto = { id:string; key:string; url:string; name:string; caption:string; uploadedAt:string };
type RoutePhoto = { id:string; dataUrl:string; key?:string; routeName:string; eventId?:number; capturedAt:string; latitude:number; longitude:number; accuracy:number; altitude:number|null; guideName:string; ownerId?:string; ownerName?:string; ownerRole?:"Katılımcı"|"Ana Rehber"|"Artçı Rehber"; syncStatus:"pending"|"synced"; x:number; y:number };
const safeRoutePoints=(value:unknown):RoutePoint[]=>Array.isArray(value)?value.filter((point):point is RoutePoint=>Boolean(point&&typeof point==="object"&&Number.isFinite(point.lat)&&Number.isFinite(point.lon)&&Math.abs(point.lat)<=90&&Math.abs(point.lon)<=180)):[];
type LiveWalker = {userId:string;name:string;lat:number;lon:number;hasAvatar:boolean;updatedAt:number;self:boolean;heading?:number};
type LiveSafetyAlert = {id:string;userId:string;name:string;kind:"sos"|"off-route";lat:number;lon:number;distanceM:number|null;createdAt:number};
type ParticipantEvent = { id:number; title: string; date: string; rawDate: string; point:string; difficulty: "Kolay" | "Orta" | "Zor"; distance: string; spots: string; routeType: RouteType; routePoints?:RoutePoint[]; routeDistanceKm?:number; durationMinutes: number; startTime: string; capacity: string; feeAmount?:number; feePayment?:"Etkinlik sonunda elden"; photos:EventPhoto[]; coverPhotoId?:string; attendance?:Attendance; approved?:boolean; staffRole?:"Ana Rehber"|"Artçı Rehber" };
type EventResponse = { name: string; status: Attendance | "pending"; approved?: boolean; absent?:boolean; userId?:string };
type MemberRequest = { id: string|number; userId?:string; email?:string; name: string; phone: string; requestedAt: string; status: "pending" | "approved" | "rejected" };
type RouteType = "Tek yön" | "Gidiş-dönüş";
type ManagedEvent = { id: number; name: string; date: string; rawDate: string; time: string; point: string; capacity: string; feeAmount?:number; feePayment?:"Etkinlik sonunda elden"; route: string; routePoints?:RoutePoint[]; routeDistanceKm?:number; routeType?: RouteType; durationMinutes?: number; leadGuide: string; leadGuideUserId?:string; sweepGuide: string; sweepGuideUserId?:string; published: boolean; publishedAt?: string; liveStartedAt?:string; cancelledAt?: string; cancellationReason?:string; completedAt?: string; editedAt?: string; capacityFullNotifiedAt?: string; responses: EventResponse[]; photos?:EventPhoto[]; coverPhotoId?:string; archivePhotos?:EventPhoto[]; archiveCoverPhotoId?:string; clonedFrom?:string; archiveWorkingCopy?:boolean; archiveSourceId?:number };
const eventParticipantResponses=(event:Pick<ManagedEvent,"leadGuide"|"sweepGuide"|"leadGuideUserId"|"sweepGuideUserId"|"responses">)=>uniqueEventParticipantResponses(event);
const approvedEventParticipants=(event:Pick<ManagedEvent,"leadGuide"|"sweepGuide"|"responses"> & Partial<Pick<ManagedEvent,"leadGuideUserId"|"sweepGuideUserId">>)=>eventParticipantResponses(event).filter(response=>response.approved&&!response.absent);
const eventStaffCount=(event:Pick<ManagedEvent,"leadGuide"|"sweepGuide">)=>new Set([event.leadGuide,event.sweepGuide].filter(Boolean)).size;
const assignedRoleMessage=(role:"Ana Rehber"|"Artçı Rehber",language:Language="tr")=>role==="Ana Rehber"?(language==="en"?"Assigned as guide":"Rehber olarak atandınız"):(language==="en"?"Assigned as sweep":"Artçı olarak atandınız");
type HikingClub = { id?:string; name: string; country: string; province: string; district: string; members: number; walks: number; kilometers: number; rating: number; reviews: number; membershipStatus?:string|null };
type ClubReview = { id:number; event:string; organization:number; guidance:number; safety:number; routeMatch:number; satisfaction:number; comment:string; createdAt:string };
type ClubProfile = { managerName?:string; name:string; description:string; phone:string; phoneCountryCode?:string; phoneNational?:string; email:string; country:string; province:string; district:string; instagram?:string; facebook?:string; updatedAt?:string };
const clubProfileDraftKey="patikayolcusu-club-profile-draft";
type ProfileGender = "male"|"female";
type SavedRoute = { id:number; routeKey?:string|null; name:string; completedAt:string; distanceKm:number; durationSeconds:number; movingDurationSeconds:number; elevationGainM:number; minElevationM:number; maxElevationM:number; averageSpeedKmh:number; maxSpeedKmh:number; routeType:RouteType; guideName:string; points:number[][]; elevationProfile:number[]; activity?:PersonalRouteActivity; routeMode?:"planned"|"recorded"; status?:"draft"|"saved"|"completed"|"suggested"|"deleted"; startName?:string; endName?:string; notes?:string; stepCount?:number; stepSource?:"device"|"estimated"; metadata?:Record<string,unknown>; clubName?:string; sweepName?:string; participantName?:string; participantPhoto?:string; participantGender?:ProfileGender; eligibleParticipants?:string[]; sharedReport?:boolean; canDelete?:boolean };
type PersonalRouteActivity = "walk"|"run"|"bike";
type RouteDifficulty = "Kolay"|"Orta"|"Zor";
type PersonalRoutePlan = { id:number; routeKey?:string; name:string; mode:"planned"|"recorded"; status:"draft"|"saved"|"suggested"; activity?:PersonalRouteActivity; startName:string; endName:string; routeType:RouteType; distanceKm:number; durationMinutes:number; averageSpeedKmh?:number; difficulty?:"Kolay"|"Orta"|"Zor"; notes:string; points:RoutePoint[]; createdAt:string; updatedAt:string };
type WalkReportData = SavedRoute & { clubName:string; sweepName:string; participantName:string; participantPhoto?:string; eligibleParticipants?:string[] };
type LiveWalkStats = { eventId:number; eventName:string; startedAt:number; lastSampleAt:number; updatedAt:number; points:RoutePoint[]; distanceKm:number; durationSeconds:number; movingDurationSeconds:number; elevationProfile:number[]; elevationGainM:number; minElevationM:number; maxElevationM:number; averageSpeedKmh:number; maxSpeedKmh:number; stepCount:number; participantCount:number };
type ClubInvitation = { id:number|string; clubName:string; name:string; phone:string; sentAt:string; status:"pending"|"accepted"|"rejected"; respondedAt?:string };
type AttendanceConfirmation = { eventName:string; eventDate:string; sentAt:string; status:"pending"|"confirmed"|"cancelled"; respondedAt?:string };
type NotificationEventState = { status:"cancelled"|"archived"|"deleted"; name:string; event?:ManagedEvent };
type HealthInfo = { eventName:string; participantName:string; hasCondition:boolean; conditions:string[]; conditionNote:string; allergies:string[]; allergyNote:string; medicine:string; medicineLocation:string; emergencyInstruction:string; emergencyContact:string; consentProcess:boolean; consentShare:boolean; updatedAt:string };
const calculateRouteDifficulty=(distanceValue:number,elevationValue:number,activity:PersonalRouteActivity="walk"):RouteDifficulty=>{
  const distanceKm=Math.max(0,Number.isFinite(distanceValue)?distanceValue:0);
  const elevationGainM=Math.max(0,Number.isFinite(elevationValue)?elevationValue:0);
  const ascentPerKm=distanceKm>.1?elevationGainM/distanceKm:0;
  const limits=activity==="bike"
    ?{easyDistance:25,easyGain:400,easyDensity:25,hardDistance:60,hardGain:1200,steepDistance:15,steepGain:800,steepDensity:45}
    :activity==="run"
      ?{easyDistance:6,easyGain:200,easyDensity:35,hardDistance:15,hardGain:600,steepDistance:5,steepGain:350,steepDensity:60}
      :{easyDistance:8,easyGain:300,easyDensity:45,hardDistance:15,hardGain:700,steepDistance:5,steepGain:450,steepDensity:70};
  // Kısa rotalarda GPS irtifa sıçraması tek başına "Zor" sonucuna yol açmamalı.
  if(distanceKm>limits.hardDistance||(distanceKm>=limits.steepDistance&&elevationGainM>=limits.steepGain&&ascentPerKm>=limits.steepDensity)||(distanceKm>=limits.steepDistance&&elevationGainM>=limits.hardGain))return "Zor";
  if(distanceKm<=limits.easyDistance&&elevationGainM<limits.easyGain&&ascentPerKm<limits.easyDensity)return "Kolay";
  return "Orta";
};
const routeActivityIcon:Record<PersonalRouteActivity,string>={walk:"🚶",run:"🏃",bike:"🚴"};
const normalizeProfileGender=(value:unknown):ProfileGender|""=>value==="female"||value==="male"?value:"";
const readCurrentProfileGender=():ProfileGender|""=>{try{return normalizeProfileGender(JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}").gender)}catch{return ""}};
const silhouetteKey=(activity:unknown,gender:unknown)=>`${activity==="run"||activity==="bike"?activity:"walk"}:${normalizeProfileGender(gender)==="female"?"female":"male"}`;
const reportGenderFor=(report:WalkReportData):ProfileGender=>{
  const localGender=readCurrentProfileGender();
  if(localGender&&report.participantName===currentProfileName())return localGender;
  return normalizeProfileGender(report.participantGender)||localGender||"male";
};
const ACTIVITY_FIGURE_FILES:Record<string,string>={
  "walk:female":"female-walk.png","walk:male":"male-walk.png",
  "run:female":"female-run.png","run:male":"male-run.png",
  "bike:female":"female-bike.png","bike:male":"male-bike.png"
};
const activityFigureUrl=(activity:unknown,gender:unknown)=>`/activity-figures/${ACTIVITY_FIGURE_FILES[silhouetteKey(activity,gender)]}`;
const activityFigureCache=new Map<string,Promise<HTMLImageElement|null>>();
function loadActivityFigure(activity:unknown,gender:unknown):Promise<HTMLImageElement|null>{
  const key=silhouetteKey(activity,gender);
  let pending=activityFigureCache.get(key);
  if(!pending){
    pending=new Promise(resolve=>{
      if(typeof Image==="undefined"){resolve(null);return}
      const image=new Image();image.decoding="async";image.onload=()=>resolve(image);image.onerror=()=>resolve(null);image.src=activityFigureUrl(activity,gender);
    });
    activityFigureCache.set(key,pending);
  }
  return pending;
}
function drawActivityFigure(ctx:CanvasRenderingContext2D,image:HTMLImageElement|null,x:number,y:number,height:number,opacity=.9){
  if(!image?.naturalWidth||!image.naturalHeight)return;
  const width=height*image.naturalWidth/image.naturalHeight;
  ctx.save();ctx.shadowColor="rgba(0,0,0,.42)";ctx.shadowBlur=10;ctx.shadowOffsetY=3;ctx.globalAlpha*=opacity;ctx.drawImage(image,x,y,width,height);ctx.restore();
}
function ActivityFigure({activity,gender,className}:{activity?:PersonalRouteActivity;gender?:ProfileGender|"";className?:string}){
  return <img className={className} src={activityFigureUrl(activity,gender)} alt="" draggable={false}/>;
}
function drawCornerAvatar(ctx:CanvasRenderingContext2D,avatar:HTMLImageElement|null,name:string,x:number,y:number,size:number){
  const initials=name.split(" ").filter(Boolean).slice(0,2).map((part:string)=>part[0]).join("").toLocaleUpperCase("tr-TR")||"●";
  ctx.save();ctx.beginPath();ctx.arc(x+size/2,y+size/2,size/2,0,Math.PI*2);ctx.clip();ctx.fillStyle="#0b7653";ctx.fillRect(x,y,size,size);
  if(avatar)ctx.drawImage(avatar,x,y,size,size);else{ctx.fillStyle="#fff";ctx.font=`800 ${Math.round(size*.34)}px Arial`;ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(initials,x+size/2,y+size/2)}
  ctx.restore();
  ctx.save();ctx.beginPath();ctx.arc(x+size/2,y+size/2,size/2,0,Math.PI*2);ctx.lineWidth=Math.max(4,size*.06);ctx.strokeStyle="#fff";ctx.stroke();
  ctx.beginPath();ctx.arc(x+size*.82,y+size*.82,size*.12,0,Math.PI*2);ctx.fillStyle="#12c47a";ctx.fill();ctx.lineWidth=Math.max(3,size*.05);ctx.strokeStyle="#fff";ctx.stroke();ctx.restore();
}
const savedRouteDifficulty=(route:SavedRoute)=>calculateRouteDifficulty(route.distanceKm,route.elevationGainM||0,route.activity||"walk");
const calculateElevationStats=(source:number[])=>{const values=source.filter(value=>Number.isFinite(value));if(!values.length)return null;const smoothed=values.map((value,index)=>{const sample=values.slice(Math.max(0,index-2),Math.min(values.length,index+3));return sample.reduce((sum,item)=>sum+item,0)/sample.length});let gain=0;let valley=smoothed[0];let peak=valley;for(const value of smoothed.slice(1)){if(value<valley){valley=value;peak=value;continue}peak=Math.max(peak,value);if(peak-valley>=8){gain+=peak-valley;valley=peak;peak=valley}}return{min:Math.round(Math.min(...smoothed)),max:Math.round(Math.max(...smoothed)),gain:Math.round(gain)}};
const estimateEventDurationMinutes=(distanceValue:number,elevationValue=0)=>{
  const distanceKm=Math.max(0,Number.isFinite(distanceValue)?distanceValue:0);
  const elevationGainM=Math.max(0,Number.isFinite(elevationValue)?elevationValue:0);
  const rawMinutes=(distanceKm/4)*60+(elevationGainM/600)*60;
  return Math.max(15,Math.ceil(rawMinutes/5)*5);
};

type ProfileMenuIconName = "profile"|"history"|"routes"|"notifications"|"privacy"|"legal"|"club"|"social"|"guides"|"security"|"performance";
function ProfileMenuIcon({name}:{name:ProfileMenuIconName}){
  const artwork={
    profile:<><circle cx="12" cy="8" r="3.2"/><path d="M5.7 19c.7-3.4 3-5.2 6.3-5.2s5.6 1.8 6.3 5.2"/></>,
    history:<><path d="M7.5 5.5A8 8 0 1 1 4 12"/><path d="M4 5v4h4M12 8v4l2.8 1.8"/></>,
    routes:<><path d="m4 6 5-2 6 2 5-2v14l-5 2-6-2-5 2Z"/><path d="M9 4v14M15 6v14"/></>,
    notifications:<><path d="M6.5 17h11l-1.4-2.2V10a4.1 4.1 0 0 0-8.2 0v4.8Z"/><path d="M10 20h4"/></>,
    privacy:<><path d="M12 3.5 19 6v5.2c0 4.3-2.6 7.4-7 9.3-4.4-1.9-7-5-7-9.3V6Z"/><path d="m9.2 12 1.8 1.8 3.9-4"/></>,
    legal:<><path d="M7 3.5h7l3 3V20H7Z"/><path d="M14 3.5V7h3M9.5 11h5M9.5 14h5M9.5 17h3"/></>,
    club:<><path d="M4 20V8l8-4 8 4v12M8 20v-6h8v6"/><path d="M9 9h.1M12 9h.1M15 9h.1"/></>,
    social:<><circle cx="6" cy="12" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="m8 11 7.8-4M8 13l7.8 4"/></>,
    guides:<><circle cx="12" cy="7.5" r="3"/><circle cx="5" cy="10" r="2"/><circle cx="19" cy="10" r="2"/><path d="M7 20v-2.2c0-3 1.8-5 5-5s5 2 5 5V20M2 19v-1.2c0-2.1 1.2-3.5 3.2-3.5M22 19v-1.2c0-2.1-1.2-3.5-3.2-3.5"/></>,
    security:<><path d="M12 3.5 19 6v5.2c0 4.3-2.6 7.4-7 9.3-4.4-1.9-7-5-7-9.3V6Z"/><path d="M9.5 12h5M12 9.5v5"/></>,
    performance:<><path d="M4 20V10M10 20V6M16 20V3M22 20H2"/><path d="m4 7 5-3 5 1 5-3"/></>
  } satisfies Record<ProfileMenuIconName,React.ReactNode>;
  return <span className="profile-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{artwork[name]}</svg></span>;
}
function NotificationSettingIcon({kind}:{kind:"event"|"club"|"safety"}){
  const artwork={
    event:<><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4M16 3v4M4 10h16M8 14h3M8 17h3"/></>,
    club:<><path d="M4 10v4h4l11 5V5L8 10Z"/><path d="M8 14l2 6h4l-2.7-4.8M22 9l-2 1M22 15l-2-1"/></>,
    safety:<><path d="M12 3 20 6v5.5c0 4.6-2.9 7.8-8 9.5-5.1-1.7-8-4.9-8-9.5V6Z"/><path d="M12 8v8M8 12h8"/></>
  };
  return <span className={`notification-setting-icon ${kind}`} aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{artwork[kind]}</svg></span>;
}

const defaultClubName = "Kulübünüz";
const liveWalkStatsKey="patikayolcusu-live-walk-stats";
const liveGeneratedRouteKey="patikayolcusu-live-generated-route";
const readLiveWalkStats=():LiveWalkStats|null=>{try{const value=JSON.parse(appStorage.getItem(liveWalkStatsKey)||"null") as LiveWalkStats|null;return value&&Number.isFinite(value.startedAt)&&Array.isArray(value.points)?{...value,points:safeRoutePoints(value.points)}:null}catch{return null}};
const snapshotLiveWalkStats=():LiveWalkStats|null=>{const value=readLiveWalkStats();if(!value)return null;const now=Date.now();const next={...value,updatedAt:now,durationSeconds:Math.max(value.durationSeconds,Math.floor((now-value.startedAt)/1000))};try{appStorage.setItem(liveWalkStatsKey,JSON.stringify(next))}catch{}return next};
type LiveLocationSample={latitude:number;longitude:number;altitude?:number|null;accuracy:number;speed?:number|null;time:number;altitudeAccuracy?:number};
const appendBackgroundLivePoints=(eventId:number,samples:LiveLocationSample[]):LiveWalkStats|null=>{
  const previous=readLiveWalkStats();
  if(!previous||previous.eventId!==eventId||samples.length===0)return null;
  let next:LiveWalkStats={...previous,points:[...previous.points]};
  let changed=false;
  for(const sample of [...samples].sort((a,b)=>a.time-b.time)){
    if(!Number.isFinite(sample.latitude)||!Number.isFinite(sample.longitude)||sample.time<=next.lastSampleAt)continue;
    const point:RoutePoint={lat:sample.latitude,lon:sample.longitude,ele:typeof sample.altitude==="number"?sample.altitude:undefined};
    const lastPoint=next.points.at(-1);
    const segmentMeters=lastPoint?personalRoutePointDistanceMeters(point,lastPoint):0;
    const gap=sample.time-next.lastSampleAt>120000;
    const deltaSeconds=Math.max(0,Math.min(300,(sample.time-next.lastSampleAt)/1000));
    const accuracy=Number.isFinite(sample.accuracy)?sample.accuracy:999;
    const accurate=accuracy<=80;
    const plausible=gap||!lastPoint||segmentMeters<=Math.max(250,deltaSeconds*12+accuracy*2);
    const addPoint=accurate&&plausible&&(!lastPoint||segmentMeters>=3);
    if(addPoint){next.points.push({...point,breakBefore:gap&&Boolean(lastPoint)});next.points=compactLiveRoutePoints(next.points)}
    const distanceKm=next.distanceKm+(addPoint&&lastPoint&&!gap?segmentMeters/1000:0);
    const rawSpeed=typeof sample.speed==="number"&&Number.isFinite(sample.speed)?Math.max(0,sample.speed*3.6):(addPoint&&deltaSeconds>0?segmentMeters/deltaSeconds*3.6:0);
    const measuredSpeed=accurate&&plausible&&rawSpeed<=30?rawSpeed:0;
    const moving=!gap&&(measuredSpeed>=1.2||(addPoint&&segmentMeters>=3));
    const movingDurationSeconds=next.movingDurationSeconds+(moving?deltaSeconds:0);
    const elevation=liveElevationFromPoint(next,point,addPoint&&!gap,segmentMeters,accuracy,sample.altitudeAccuracy);
    next={...next,...elevation,lastSampleAt:sample.time,updatedAt:sample.time,distanceKm,durationSeconds:Math.max(next.durationSeconds,Math.floor((sample.time-next.startedAt)/1000)),movingDurationSeconds:Math.round(movingDurationSeconds),averageSpeedKmh:movingDurationSeconds>0?distanceKm/(movingDurationSeconds/3600):0,maxSpeedKmh:Math.max(next.maxSpeedKmh,measuredSpeed),stepCount:estimateSteps(distanceKm)};
    changed=true;
  }
  if(!changed)return null;
  appStorage.setItem(liveWalkStatsKey,JSON.stringify(next));
  return next;
};
const appendBackgroundLivePoint=(eventId:number,point:RoutePoint,sampleAt:number,accuracy:number,speed:number|null,altitudeAccuracy?:number):LiveWalkStats|null=>appendBackgroundLivePoints(eventId,[{latitude:point.lat,longitude:point.lon,altitude:point.ele,accuracy,speed,time:sampleAt,altitudeAccuracy}]);
const isPublishedEventNotice=(item:Announcement)=>item.kind==="announcement"&&(item.eventId!==undefined||item.title==="Yeni etkinlik yayınlandı"||item.title==="New event published");
const eventNoticeMessage=(event:ManagedEvent)=>event.cancelledAt?`${event.name} etkinliği iptal edildi. İptal nedeni: ${event.cancellationReason||"Belirtilmedi"}.`:`${event.name} · ${event.date} · ${event.time}. Etkinlik ayrıntılarını inceleyip katılım durumunuzu bildirebilirsiniz.`;
const syncEventAnnouncement=(event:ManagedEvent,createIfMissing=false)=>{
  let announcements:Announcement[]=[];
  try{announcements=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]")}catch{}
  const matching=announcements.filter(item=>item.eventId===event.id&&isPublishedEventNotice(item));
  const existing=matching[0];
  if(!existing&&!createIfMissing)return;
  const notice:Announcement={id:existing?.id||Date.now()+3,title:event.cancelledAt?"Etkinlik iptal edildi":"Yeni etkinlik yayınlandı",message:eventNoticeMessage(event),sentAt:event.cancelledAt||existing?.sentAt||event.publishedAt||new Date().toISOString(),recipients:existing?.recipients||event.responses.length,eventId:event.id,eventName:event.name,kind:"announcement"};
  const next=[notice,...announcements.filter(item=>!(item.eventId===event.id&&isPublishedEventNotice(item)))];
  appStorage.setItem("patikayolcusu-announcements",JSON.stringify(next));
  if(event.cancelledAt){try{const readIds:number[]=JSON.parse(appStorage.getItem("patikayolcusu-read-announcements")||"[]");void persistUserPreference("readAnnouncements",readIds.filter(id=>id!==notice.id))}catch{}}
  window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
};
const normalizeNoticeText=(value:unknown)=>String(value??"").trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR");
const announcementMergeKey=(item:Announcement)=>{
  if(item.eventId!==undefined){
    const kind=item.kind??"announcement";
    if(kind==="assignment"||kind==="approval")return `${kind}:${item.eventId}:${normalizeNoticeText(item.recipientName)}`;
    if(kind==="capacity")return `capacity:${item.eventId}`;
    if(kind==="announcement")return `published:${item.eventId}`;
  }
  return `id:${String(item.id)}`;
};
const announcementSignature=(item:Announcement)=>[
  item.kind??"announcement",
  normalizeNoticeText(item.title),
  normalizeNoticeText(item.message),
  normalizeNoticeText(item.recipientName),
].join("|");
const mergeAnnouncements=(local:Announcement[],remote:Announcement[])=>{
  const merged=new Map<string,Announcement>();
  const signatureKeys=new Map<string,string>();
  const add=(item:Announcement)=>{
    const key=announcementMergeKey(item);
    const signature=announcementSignature(item);
    const targetKey=merged.has(key)?key:(signatureKeys.get(signature)||key);
    const existing=merged.get(targetKey);
    if(existing)merged.set(targetKey,{...item,id:announcementSignature(existing)===signature?existing.id:item.id,kind:existing.kind??item.kind});
    else merged.set(targetKey,item);
    signatureKeys.set(signature,targetKey);
  };
  local.forEach(add);
  remote.forEach(add);
  return [...merged.values()].sort((a,b)=>Date.parse(b.sentAt)-Date.parse(a.sentAt));
};

const mergeClubReviews=(local:ClubReview[],remote:ClubReview[])=>{
  const merged=new Map<string,ClubReview>();
  [...remote,...local].forEach(item=>{
    if(item&&typeof item.event==="string")merged.set(String(item.id??`${item.event}:${item.createdAt}`),item);
  });
  return [...merged.values()];
};

const migrateLocalClubReviews=async(local:ClubReview[],serverReviewedEvents:string[])=>{
  const serverEvents=new Set(serverReviewedEvents);
  const migrated:ClubReview[]=[];
  const migratedEvents=new Set<string>();
  for(const item of local){
    if(!item||typeof item.event!=="string"||!item.event.trim())continue;
    if(serverEvents.has(item.event)||appStorage.getItem(`patikayolcusu-reviewed:${item.event}`)!=="1")continue;
    try{
      const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"review.create",event:item.event,organization:item.organization,guidance:item.guidance,safety:item.safety,routeMatch:item.routeMatch,satisfaction:item.satisfaction,comment:item.comment||""})});
      if(!response.ok)continue;
      const created=await response.json() as {review?:ClubReview};
      if(created.review){migrated.push(created.review);migratedEvents.add(created.review.event)}
    }catch{/* Bir sonraki eşitlemede yeniden denenir. */}
  }
  return {migrated,cleanedLocal:local.filter(item=>!item||!migratedEvents.has(item.event))};
};

type CentralUserPreferences={participantAlerts?:Record<string,boolean>;consents?:Record<string,boolean>;readAnnouncements?:Array<string|number>;dismissedHistoryRoutes?:number[]};
const USER_PREF_STORAGE:Record<keyof CentralUserPreferences,string>={
  participantAlerts:"patikayolcusu-participant-alerts",
  consents:"patikayolcusu-consents",
  readAnnouncements:"patikayolcusu-read-announcements",
  dismissedHistoryRoutes:"patikayolcusu-dismissed-history-routes",
};
const readUserPreference=<K extends keyof CentralUserPreferences>(key:K):CentralUserPreferences[K]|undefined=>{
  try{const raw=appStorage.getItem(USER_PREF_STORAGE[key]);if(!raw)return undefined;const parsed=JSON.parse(raw);return parsed??undefined}catch{return undefined}
};
const USER_PREF_PENDING_KEY="patikayolcusu-pending-user-preferences";
const readPendingPreferenceKeys=():string[]=>{try{const parsed=JSON.parse(appStorage.getItem(USER_PREF_PENDING_KEY)||"[]");return Array.isArray(parsed)?parsed.filter((item):item is string=>typeof item==="string"):[]}catch{return[]}};
const writePendingPreferenceKeys=(keys:string[])=>{try{if(keys.length)appStorage.setItem(USER_PREF_PENDING_KEY,JSON.stringify([...new Set(keys)]));else appStorage.removeItem(USER_PREF_PENDING_KEY)}catch{/* Bekleyen tercih işareti yazılamadı. */}};
const markPreferencePending=(key:string,pending:boolean)=>{const current=readPendingPreferenceKeys();writePendingPreferenceKeys(pending?[...current,key]:current.filter(item=>item!==key))};
const pushUserPreferences=async(patch:CentralUserPreferences)=>{
  try{const response=await apiFetch("/api/user-preferences",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({preferences:patch})});if(response.ok){const sent=new Set(Object.keys(patch));writePendingPreferenceKeys(readPendingPreferenceKeys().filter(key=>!sent.has(key)))}return response.ok}catch{return false}
};
const persistUserPreference=async<K extends keyof CentralUserPreferences>(key:K,value:NonNullable<CentralUserPreferences[K]>)=>{
  try{appStorage.setItem(USER_PREF_STORAGE[key],JSON.stringify(value))}catch{/* Yerel önbellek yazılamasa da sunucu kaydı denenir. */}
  markPreferencePending(key,true);
  return pushUserPreferences({[key]:value} as CentralUserPreferences);
};

const ROUTE_PHOTO_CACHE_KEY="patikayolcusu-live-route-photos";
const readRoutePhotoCache=()=>{
  try{const parsed=JSON.parse(appStorage.getItem(ROUTE_PHOTO_CACHE_KEY)||"[]");return Array.isArray(parsed)?parsed.filter((item):item is RoutePhoto=>Boolean(item)&&typeof item==="object"&&typeof item.id==="string"):[]}catch{return[]}
};
const writeRoutePhotoCache=(photos:RoutePhoto[])=>{
  try{appStorage.setItem(ROUTE_PHOTO_CACHE_KEY,JSON.stringify(photos))}catch{/* Yerel önbellek yazılamadı. */}
  window.dispatchEvent(new Event("patikayolcusu-route-photos-updated"));
};
const mergeRoutePhotoLists=(local:RoutePhoto[],remote:RoutePhoto[])=>{
  const merged=new Map<string,RoutePhoto>();
  [...remote,...local].forEach(photo=>{if(photo&&typeof photo.id==="string")merged.set(photo.id,photo)});
  return [...merged.values()];
};
const uploadRoutePhotoToServer=async(photo:RoutePhoto):Promise<RoutePhoto|null>=>{
  try{
    const blob=await (await fetch(photo.dataUrl)).blob();
    const form=new FormData();
    form.append("file",new File([blob],`${photo.id}.jpg`,{type:blob.type||"image/jpeg"}));
    form.append("metadata",JSON.stringify({routeName:photo.routeName,eventId:photo.eventId,ownerId:photo.ownerId,ownerName:photo.ownerName,ownerRole:photo.ownerRole,guideName:photo.guideName,capturedAt:photo.capturedAt,latitude:photo.latitude,longitude:photo.longitude,accuracy:photo.accuracy,altitude:photo.altitude,x:photo.x,y:photo.y}));
    const response=await apiFetch("/api/route-photos",{method:"POST",body:form});
    if(!response.ok)return null;
    const data=await response.json() as {photo?:RoutePhoto};
    return data.photo&&typeof data.photo.id==="string"?data.photo:null;
  }catch{return null}
};

const replaceClubNameInValue=(value:unknown,previous:string,next:string):unknown=>{
  if(typeof value==="string")return previous.length>3?value.replaceAll(previous,next):value;
  if(Array.isArray(value))return value.map(item=>replaceClubNameInValue(item,previous,next));
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,replaceClubNameInValue(item,previous,next)]));
  return value;
};
const syncStoredClubName=(previous:string,next:string)=>{
  if(typeof window==="undefined"||!previous||!next||previous===next)return;
  for(let index=0;index<appStorage.length;index++){
    const key=appStorage.key(index);
    if(!key?.startsWith("patikayolcusu-")||key==="patikayolcusu-club-profile")continue;
    const raw=appStorage.getItem(key);if(!raw||!raw.includes(previous))continue;
    try{appStorage.setItem(key,JSON.stringify(replaceClubNameInValue(JSON.parse(raw),previous,next)))}catch{appStorage.setItem(key,raw.replaceAll(previous,next))}
  }
};
const readSavedClubName = () => {
  if (typeof window === "undefined") return defaultClubName;
  try {
    const saved = appStorage.getItem("patikayolcusu-club-profile");
    if (!saved) return defaultClubName;
    return (JSON.parse(saved) as ClubProfile).name?.trim() || defaultClubName;
  } catch { return defaultClubName; }
};
function useClubName() {
  const [clubName,setClubName]=useState(defaultClubName);
  useEffect(()=>{
    const refresh=()=>setClubName(readSavedClubName());
    refresh();
    apiFetch("/api/club-profile").then(response=>response.ok?response.json():null).then((profile:ClubProfile|null)=>{if(profile?.name&&!appStorage.getItem(clubProfileDraftKey))setClubName(appStorage.getItem("patikayolcusu-club-profile")?readSavedClubName():profile.name.trim())}).catch(()=>{});
    window.addEventListener("patikayolcusu-club-profile-updated",refresh);
    window.addEventListener("storage",refresh);
    return()=>{window.removeEventListener("patikayolcusu-club-profile-updated",refresh);window.removeEventListener("storage",refresh)};
  },[]);
  return clubName;
}

function useClubImage() {
  const [clubImage,setClubImage]=useState("");
  useEffect(()=>{
    let active=true;
    const refresh=()=>{const clubId=activeClubId();const query=clubId?`&clubId=${encodeURIComponent(clubId)}`:"";void apiFetch(`/api/club-logo?meta=1${query}`,{cache:"no-store"}).then(async response=>response.ok?await response.json() as {url?:string}:null).then(data=>{if(active)setClubImage(typeof data?.url==="string"?data.url:"")}).catch(()=>{if(active)setClubImage("")})};
    refresh();
    window.addEventListener("patikayolcusu-club-image-updated",refresh);
    window.addEventListener("storage",refresh);
    window.addEventListener("patikayolcusu-club-profile-updated",refresh);
    window.addEventListener("focus",refresh);
    return()=>{active=false;window.removeEventListener("patikayolcusu-club-image-updated",refresh);window.removeEventListener("patikayolcusu-club-profile-updated",refresh);window.removeEventListener("storage",refresh);window.removeEventListener("focus",refresh)};
  },[]);
  return clubImage;
}

const englishText: Record<string,string> = {
  "DOĞADA BİRLİKTE, GÜVENLE":"TOGETHER AND SAFE IN NATURE", "Nasıl devam etmek istersiniz?":"How would you like to continue?",
  "Bu seçim hesabınızın yetkilerini belirler. Kulüp hesabı doğrulama sonrasında yönetim ekranını açar.":"This choice determines your account permissions. A club account opens the management area after verification.",
  "Katılımcı olarak":"Continue as participant", "Kulüp olarak":"Continue as club", "Yürüyüşleri keşfet, başvur ve ekibini canlı takip et.":"Discover hikes, apply and follow your team live.", "♢ Tek hesap · Ortak güvenlik sistemi · Anlık senkronizasyon":"♢ One account · Shared safety system · Instant sync",
  "Etkinlik, başvuru ve canlı yürüyüşleri yönet.":"Manage events, applications and live hikes.", "Tek hesap · Ortak güvenlik sistemi · Anlık senkronizasyon":"One account · Shared safety system · Instant sync",
  "Panel":"Dashboard", "Etkinlik":"Event", "Etkinlikler":"Events", "Bildirimler":"Notifications", "Canlı":"Live", "Kulüpler":"Clubs", "Profil":"Profile",
  "Kulüp Yönetimi":"Club Management", "Katılımcı":"Participant", "Rehber":"Guide", "Artçı":"Sweep", "Ana Sayfa":"Home", "Geri":"Back", "Kapat":"Close", "Vazgeç":"Cancel", "Kaydet":"Save", "Ekle":"Add", "Kaldır":"Remove", "Aktif":"Active",
  "ETKİNLİK YÖNETİMİ":"EVENT MANAGEMENT", "Yeni yürüyüş oluştur":"Create a new hike", "Etkinliği düzenle":"Edit event", "Etkinlik oluştur":"Create event", "Etkinlik arşivi":"Event archive", "YAYINDAKİ ETKİNLİKLER":"PUBLISHED EVENTS",
  "Katılımcıların görebildiği etkinlikler tarih sırasıyla listelenir.":"Events visible to participants are listed by date.", "Oluşturduğunuz yürüyüşleri buradan düzenleyin ve yayınlayın.":"Edit and publish the hikes you create here.", "Etkinlik adı, tarih veya buluşma noktası ara":"Search by event name, date or meeting point", "Etkinlik arşivinde ara":"Search event archive", "Aramanızla eşleşen etkinlik bulunamadı":"No events match your search", "Etkinlik adını, tarihi veya buluşma noktasını değiştirerek yeniden deneyin.":"Try changing the event name, date or meeting point.", "Yeni etkinlik yayınlandı":"New event published",
  "Rotayı başlat":"Start route", "Rotayı başlat ve bildir":"Start route and notify", "Rotayı sonlandır?":"End route?", "Evet, rotayı sonlandır":"Yes, end route", "Parkur ara":"Search routes", "Kayıtlı parkurlarınız arasından seçim yapın":"Choose from your saved routes",
  "Mesafe":"Distance", "Toplam süre":"Total time", "Hareket süresi":"Moving time", "Ortalama hız":"Average speed", "En yüksek hız":"Maximum speed", "İrtifa kazanımı":"Elevation gain", "Başlangıç":"Start", "Bitiş":"Finish", "Başlangıca dönüş":"Return to start", "İrtifa profili":"Elevation profile", "Bu parkuru etkinliğe yükle":"Use this route for an event",
  "Kulüp Profili":"Club Profile", "Kulüp Bilgileri":"Club Details", "Performans":"Performance", "Rehberler":"Guides", "Güvenlik":"Security", "Bu bölümde yalnızca kulübün kurumsal ve iletişim bilgileri yer alır.":"Only the club's organizational and contact details appear here.",
  "Kulüp logosu":"Club logo", "Kulüp bilgileri":"Club details", "Kulüp adı":"Club name", "Kulüp hakkında":"About the club", "Kulüp telefonu":"Club phone", "Kulüp telefon ülkesi":"Club phone country", "Kulüp telefon numarası":"Club phone number", "Kulüp e-posta adresi":"Club email address", "Kulübün bulunduğu yer":"Club location", "Ülke":"Country", "Şehir":"City", "İlçe":"District", "Ülke seçin":"Select a country", "Kulüp bilgilerini kaydet":"Save club details",
  "Dünya ülkeleri arasından seçim yapın; şehir ve ilçeyi yazarak girin.":"Choose from all countries; enter the city and district.", "Tüm dünya ülkeleri desteklenir; ülke, şehir ve ilçe bilgileri kulüp aramalarında görünür.":"All countries are supported; country, city and district appear in club searches.",
  "Profil bilgilerim":"My profile", "Yürüyüş geçmişim":"My hike history", "Bildirim ayarları":"Notification settings", "Gizlilik ve güvenlik":"Privacy and security", "Yasal ve Gizlilik":"Legal and Privacy", "Fotoğraf ekle veya değiştir":"Add or change photo", "Profil fotoğrafı":"Profile photo", "Fotoğraf ekle":"Add photo", "Fotoğrafı değiştir":"Change photo", "Ad Soyad":"Full name", "Telefon":"Phone", "Telefon ülkesi":"Phone country", "Telefon numarası":"Phone number", "Kimlik / Pasaport Numarası":"Identity / Passport number", "E-posta":"Email",
  "Değişiklikleri kaydet ve kulüplere gönder":"Save changes and send to clubs", "Kulüp yönetimine geç":"Switch to club management", "Katılımcı görünümüne geç":"Switch to participant view", "Bildirim tercihleri":"Notification preferences", "Etkinlik bildirimleri":"Event notifications", "Kulüp duyuruları":"Club announcements", "Güvenlik uyarıları":"Safety alerts", "Üye profil güncellemesi":"Member profile update", "Kaydettiğiniz profil bilgileri bağlı kulüplerde güncellenir ve kulüp yönetimine bildirim gönderilir.":"Your saved profile details are updated in linked clubs and club management is notified.",
  "Şifremi değiştir":"Change my password", "Aktif oturumlar":"Active sessions", "Konum gizliliği":"Location privacy", "Kullanım Koşulları":"Terms of Use", "Gizlilik Politikası":"Privacy Policy", "Açık Rıza ve İzinler":"Consent and Permissions", "Verilerim ve Hesabım":"My Data and Account", "Canlı konum paylaşımı":"Live location sharing", "Arka planda konum":"Background location", "Sağlık ve acil durum bilgileri":"Health and emergency information",
  "Etkinlik Ayrıntısı":"Event Details", "ETKİNLİK AYRINTISI":"EVENT DETAILS", "Katılım onaylandı":"Attendance approved", "Yürüyüş istatistikleri":"Hike statistics", "Süre":"Duration", "Yükselme":"Elevation", "Zorluk":"Difficulty", "Rota":"Route", "Ana rehber":"Lead guide", "Kolay":"Easy", "Orta":"Moderate", "Zor":"Hard", "Tek yön":"One way", "Gidiş-dönüş":"Round trip",
  "Katılıyorum":"I'm joining", "Düşünüyorum":"Maybe", "Katılmıyorum":"I'm not joining", "Onayla":"Approve", "Reddet":"Reject", "SOS için 3 saniye basılı tut":"Hold for 3 seconds for SOS", "Beklemede":"Waiting", "önde":"ahead", "arkada":"behind", "Hava koşulları nedeniyle iptal et":"Cancel due to weather conditions", "Duyurular":"Announcements", "Gönder":"Send", "Ara":"Search", "Dil":"Language", "Türkçe":"Turkish", "İngilizce":"English"
  ,"ETKİNLİKLER":"EVENTS", "Yaklaşan yürüyüşler":"Upcoming hikes", "Rotaları haritada incele, ayrıntıları gör ve katılım durumunu bildir.":"View routes on the map, see details and share your attendance status.", "Henüz yayında etkinlik yok":"No published events yet", "Yönetici bir etkinliği yayınladığında burada görünecek ve başvuru yapabileceksin.":"When the manager publishes an event, it will appear here and you can apply."
};

Object.assign(englishText, {
  "Doğada güzel bir gün.":"A beautiful day in nature.", "Yeni yürüyüş":"New hike", "Yeni etkinlik":"New event", "GPX rota dosyasıyla oluştur":"Create with a GPX route file", "Katılımcı Listesi":"Participant List", "Onaylı katılımcıları ve PDF'yi yönet":"Manage approved participants and the PDF", "Tüm katılımcılara toplu mesaj gönder":"Send a message to all participants", "YENİ OLUŞTURULANLAR":"NEWLY CREATED", "Taslak etkinlikler":"Draft events", "Henüz katılımcılara görünmez. Kontrol edip yayınlayabilirsiniz.":"Not visible to participants yet. Review and publish when ready.",
  "Etkinlik bilgileri":"Event details", "Etkinlik adı":"Event name", "Tarih":"Date", "Buluşma noktası":"Meeting point", "Buluşma saati":"Meeting time", "Katılım ücreti (₺)":"Participation fee (₺)", "Katılımcıdan ücret alınmaz.":"Participants are not charged.", "Ödeme etkinlik sonunda elden alınır.":"Payment is collected in cash at the end of the event.", "Parkur yönü":"Route direction", "Ortalama toplam süreyi girin":"Enter the estimated total duration", "Toplam süre · Saat":"Total duration · Hours", "Dakika":"Minutes", "Rehber görevlendirmesi":"Guide assignment", "Artçı":"Sweep guide", "GPX rota dosyası yükle":"Upload GPX route file", "Parkur arşivinden çağır":"Choose from route archive", "Kayıtlı parkuru kullan":"Use a saved route", "Etkinliği oluştur":"Create event", "Yayınla":"Publish", "Düzenle":"Edit", "Harita":"Map", "Katılım cevapları":"Attendance responses", "Katılan":"Joining", "Düşünen":"Maybe", "Katılmıyor":"Not joining", "Onaylı":"Approved", "Onay bekliyor":"Awaiting approval", "Yayında":"Published", "İptal edildi":"Cancelled", "Tamamlandı":"Completed", "Etkinliği incele":"View event", "Kararını değiştir":"Change response",
  "ETKİNLİK ONAYI":"EVENT APPROVAL", "Etkinlik yayınlansın mı?":"Publish this event?", "Evet, yayınla ve bildirim gönder":"Yes, publish and notify", "Yeni kopya yayınlansın mı?":"Publish the new copy?", "Yeni kopyayı yayınla":"Publish new copy", "Katılım teyidi gönder":"Send attendance confirmation", "Onaylı katılımcılara iki seçenekli teyit kartı gönderilir.":"Approved participants receive a two-option confirmation card.", "Teyidi hazırla →":"Prepare confirmation →", "Teyidi yeniden gönder":"Resend confirmation", "Etkinliğe katılmaya davetlisiniz":"You're invited to join the event", "Katılım daveti gönder":"Send join invitation", "Katılım daveti gönderildi":"Join invitation sent", "Etkinlik daveti":"Event invitation", "ETKİNLİK DAVETİ":"EVENT INVITATION", "Düşünüyor":"Maybe", "Gönderildi":"Sent", "Gönderiliyor…":"Sending…", "Katılımcı hesabı bekleniyor":"Participant account is still syncing", "Kontenjan dolu":"Event is full", "Katılmak istiyorsanız yerimiz var. Etkinlik sayfasından “Katılıyorum” seçin.":"There is a place available if you want to join. Choose “I'm joining” on the event page.", "Etkinliği iptal et":"Cancel event", "Bu işlem etkinliği iptal eder ve tüm katılımcılara bildirim gönderir.":"This cancels the event and notifies all participants.", "Hava koşulları nedeniyle iptal edilsin mi?":"Cancel due to weather conditions?", "Etkinlik iptal edilecek ve tüm katılımcılara bildirim gönderilecek.":"The event will be cancelled and all participants will be notified.", "Evet, hava koşulları nedeniyle iptal et":"Yes, cancel due to weather conditions",
  "Etkinlik arşivi":"Event archive", "Parkur Arşivi":"Route Archive", "YENİ ETKİNLİK · ROTA SEÇİMİ":"NEW EVENT · SELECT ROUTE", "Parkur adına göre ara":"Search by route name", "Parkur adıyla ara":"Search routes by name", "Parkurlar yükleniyor…":"Loading routes…", "Bu isimde kayıtlı parkur bulunamadı.":"No saved route found with this name.", "KAYITLI PARKUR":"SAVED ROUTE", "Bu parkuru etkinliğe yükle":"Use this route for an event", "Rota dosyası bekleniyor":"Waiting for route file", "Güzergâh hazır":"Route ready", "Yakınlaştırarak rota çizgisini inceleyebilirsiniz.":"Zoom in to inspect the route line.", "Yalnızca rota yeni etkinliğe aktarıldı":"Only the route was copied to the new event", "Arşivdeki eski kayıt değişmeden korunacak. Yeni etkinlik boş katılımcı listesiyle yayınlanacak.":"The archived record will remain unchanged. The new event will be published with an empty participant list.",
  "CANLI YÜRÜYÜŞ":"LIVE HIKE", "Rota hazır":"ROUTE READY", "PARKUR DIŞI":"OFF ROUTE", "VERİ GÖNDERİMİ":"DATA INTERVAL", "Bu mesafe aşılınca alarm verilir.":"An alert is triggered when this distance is exceeded.", "Konum ve yürüyüş verileri bu aralıkla gönderilir.":"Location and hike data are sent at this interval.", "Yalnızca ana rehber değiştirebilir.":"Only the lead guide can change this.", "PARKUR DIŞI ALARMI":"OFF-ROUTE ALERT", "Rehber canlı takip ayarları":"Guide live tracking settings", "Rehber konumu güncel":"Guide location updated", "Rehber rotayı başlatınca aktif olacak":"Activates when the guide starts the route", "Rehber ve artçı mesafeleri":"Guide and sweep distances", "Ana menüye dön":"Back to main menu", "Rotayı sonlandır":"End route", "Vazgeç, rota aktif kalsın":"Cancel, keep route active", "Parkuru kaydet":"Save route", "Gerçekleşen harita, GPS noktaları, irtifa, hız ve süre bilgileri kulübün parkur arşivinde saklanacak.":"The completed map, GPS points, elevation, speed and duration will be saved in the club's route archive.", "Parkur adı":"Route name", "Yeni yürüyüş rotası":"New hike route",
  "TOPLULUK":"COMMUNITY", "Doğa kulüpleri":"Hiking clubs", "Kulüp bölge araması":"Club location search", "İl / Şehir":"Province / City", "İlçe / Bölge":"District / Region", "Aramayı temizle":"Clear search", "kulüp bulundu":"clubs found", "üye":"members", "yürüyüş":"hikes", "değerlendirme":"reviews", "Üye olmak istiyorum":"Request membership", "Başvurular açık":"Applications open", "Kulüp onayı bekliyor":"Awaiting club approval",
  "Bildirimlerin":"Notifications", "Henüz bildirimin yok":"You have no notifications yet", "Bir kulüp davet veya duyuru gönderdiğinde burada görünecek.":"Club invitations and announcements will appear here.", "Bildirimlere dön":"Back to notifications", "Tüm duyuruları okundu olarak işaretle":"Mark all announcements as read", "Kulüp davetleri":"Club invitations", "Seni kulüp üyesi olmaya davet ediyor.":"Invites you to become a club member.", "Kabul et":"Accept", "Daveti reddet":"Decline invitation", "Kulüp daveti reddedilsin mi?":"Decline club invitation?", "Şimdi değil":"Not now", "Katılımını kesinleştirmek için teyit verir misin?":"Would you like to confirm your attendance?", "Katılacağım":"I will attend", "Katılamayacağım":"I cannot attend", "Katılımı iptal et":"Cancel attendance", "Katılım iptal edilsin mi?":"Cancel your attendance?", "Evet, katılımımı iptal et":"Yes, cancel my attendance", "Vazgeç, katılımım devam etsin":"Keep my attendance",
  "TOPLU İLETİŞİM":"GROUP COMMUNICATION", "Gönderdiğiniz duyurular burada listelenir.":"Your announcements are listed here.", "Yeni duyuru":"New announcement", "Tüm katılımcılara uygulama bildirimi olarak iletilir.":"Delivered to all participants as an in-app notification.", "Duyuru başlığı":"Announcement title", "Mesaj":"Message", "Katılımcılara iletmek istediğiniz mesajı yazın...":"Write the message you want to send to participants…", "Tüm katılımcılar seçili":"All participants selected", "Duyuruyu gönder":"Send announcement", "Henüz duyuru gönderilmedi":"No announcements sent yet", "Gönderilen toplu mesajlar burada listelenecek.":"Sent group messages will appear here.",
  "HESAP BİLGİLERİ":"ACCOUNT DETAILS", "T.C. Kimlik Numarası":"National ID number", "Kulüplerle otomatik güncelleme":"Automatic club updates", "Fotoğraf, ad-soyad ve telefon değişiklikleri üye olduğunuz 3 kulübe kaydedilir.":"Photo, name and phone changes are saved to your three clubs.", "TAMAMLANAN ETKİNLİKLER":"COMPLETED EVENTS", "Değerlendir":"Review", "Değerlendirildi":"Reviewed", "TERCİHLER":"PREFERENCES", "Yeni yürüyüşler ve katılım durumu":"New hikes and attendance status", "Kulübün gönderdiği toplu mesajlar":"Group messages from the club", "SOS ve canlı yürüyüş bildirimleri":"SOS and live hike notifications", "HESAP GÜVENLİĞİ":"ACCOUNT SECURITY", "Telefonunuza güvenli bağlantı gönderilir":"A secure link is sent to your phone", "Bu iPhone · Şimdi aktif":"This iPhone · Active now", "Yalnızca yürüyüş sırasında rehberle paylaşılır":"Shared with the guide only during a hike",
  "AYARLAR":"SETTINGS", "Verilerinizin nasıl kullanıldığını inceleyin ve tercihlerinizi yönetin.":"Review how your data is used and manage your preferences.", "Uygulama kuralları ve sorumluluklar":"App rules and responsibilities", "Toplanan veriler ve kullanım amaçları":"Collected data and purposes of use", "KVKK Aydınlatma Metni":"Data Protection Notice", "Veri işleme, aktarım ve başvuru hakları":"Data processing, transfers and data subject rights", "Konum, sağlık ve iletişim tercihleri":"Location, health and communication preferences", "Bildirim Tercihleri":"Notification Preferences", "Zorunlu ve isteğe bağlı bildirimler":"Required and optional notifications", "Hesap ve verileri silme":"Delete account and data", "Her tercih ayrı yönetilir. İsteğe bağlı rızanızı dilediğiniz zaman geri çekebilirsiniz.":"Each preference is managed separately. You may withdraw optional consent at any time.", "Kulüple profil paylaşımı":"Share profile with clubs", "Tanıtım mesajları":"Promotional messages", "WhatsApp bilgilendirmeleri":"WhatsApp updates", "Verilerimi görüntüle":"View my data", "Verilerimi indir":"Download my data", "Konum geçmişimi sil":"Delete location history", "Hesabımı ve verilerimi sil":"Delete my account and data",
  "KULÜP YÖNETİMİ":"CLUB MANAGEMENT", "Katılımcı profiliniz":"Your participant profile", "Etkinliklere kendi adınıza katılın ve diğer kulüpleri görün":"Join events in your own name and browse other clubs", "Katılımcı görünümüne geç →":"Switch to participant view →", "Kulüp profil resmi":"Club profile image", "Katılımcılar kulübünüzü bu görselle tanır. JPG veya PNG, en fazla 5 MB.":"Participants recognize your club by this image. JPG or PNG, up to 5 MB.", "Logoyu değiştir":"Change logo", "Kulüp logosu yükle":"Upload club logo", "Yöneticiye değil, kulübün kendisine ait bilgileri girin.":"Enter information belonging to the club, not the manager.", "Kayıtlı kullanıcılar":"Registered users", "Bilgilerini görmek veya kullanıcıyı yönetmek için kişiye dokunun.":"Tap a person to view details or manage the user.", "Ekle":"Add", "Bildirim tercihleri":"Notification preferences", "Kulüp yönetimine hangi durumlarda bildirim geleceğini seçin.":"Choose when club management receives notifications.", "Yeni etkinlik başvurusu":"New event application", "Katılım yanıtı değişikliği":"Attendance response change", "SOS ve güvenlik uyarıları":"SOS and safety alerts", "Rota başlangıç ve bitiş özeti":"Route start and finish summary", "Telefon ve uygulama içi bildirim":"Phone and in-app notification", "Her zaman açık tutulması önerilir.":"Recommended to keep enabled at all times.",
  "Yönetici yetkileri":"Admin permissions", "Şifre ve giriş güvenliği":"Password and sign-in security", "Konum verisi saklama":"Location data retention", "Kulüp hesabının erişim ve veri güvenliği ayarları.":"Access and data security settings for the club account.", "Güvenlik durumu":"Security status", "Yüksek koruma":"High protection", "Standart koruma":"Standard protection", "İki adımlı doğrulama açık":"Two-step verification is enabled", "İki adımlı doğrulamayı açmanız önerilir":"We recommend enabling two-step verification", "Kulüp paneline erişebilen kişileri yönetin":"Manage who can access the club dashboard", "Şifre değiştirin ve iki adımlı doğrulamayı açın":"Change your password and enable two-step verification", "Hesabın açık olduğu cihazları kontrol edin":"Review devices signed in to the account", "Canlı yürüyüş kayıtlarının saklama süresini belirleyin":"Set how long live hike records are retained", "YÖNETİCİ":"MANAGER", "Ana yönetici · Tüm yetkiler":"Lead manager · Full access", "YÖNETİCİ YARDIMCISI":"ASSISTANT MANAGER", "Etkinlik ve katılımcı yönetimi":"Event and participant management", "Değiştir ›":"Change ›", "Önemli işlemlerde yönetici onayı":"Manager approval for important actions", "İki adımlı doğrulama":"Two-step verification", "Şifreyi değiştir":"Change password", "Mevcut şifre":"Current password", "Yeni şifre":"New password", "Yeni şifre tekrar":"Repeat new password", "Şifreyi güncelle":"Update password", "Bu cihaz":"This device", "Oturumu kapat":"Sign out", "Diğer tüm oturumları kapat":"Sign out all other sessions", "Canlı konum kayıtlarını saklama süresi":"Live location retention period", "Yürüyüş bitince sil":"Delete when hike ends",
  "KULÜP PERFORMANSI":"CLUB PERFORMANCE", "doğrulanmış değerlendirme":"verified reviews", "Tamamlanan yürüyüş":"Completed hikes", "Toplam mesafe":"Total distance", "Tamamlanan yürüyüşler":"Completed hikes", "İstatistik ve performans ayrıntıları için etkinliğe dokunun.":"Tap an event for statistics and performance details.", "Performans ve katılımcı değerlendirmeleri":"Performance and participant reviews", "Anonim değerlendirme":"Anonymous review", "ANONİM KULÜP DEĞERLENDİRMESİ":"ANONYMOUS CLUB REVIEW", "Deneyimini 1–5 yıldız arasında değerlendir.":"Rate your experience from 1 to 5 stars.", "Organizasyon ve bilgilendirme":"Organization and communication", "Rehber ve artçı yönetimi":"Guide and sweep management", "Parkurun açıklamaya uygunluğu":"Route accuracy", "Genel memnuniyet":"Overall satisfaction", "Görüş ve önerin":"Comments and suggestions", "Değerlendirmeyi gönder":"Submit review",
  "Kullanıcı ekle":"Add user", "Kişiyi adı ve telefonuyla ekleyin. Diğer kişisel bilgileri kullanıcı kendi profilinde tamamlayacak.":"Add the person with their name and phone number. They will complete the remaining profile details.", "Telefon Numarası":"Phone number", "Kullanıcının tamamlayacağı bilgiler":"Information completed by the user", "T.C. kimlik · Profil resmi · Üyelik bilgileri":"National ID · Profile photo · Membership details", "Ekle ve daveti oluştur":"Create user and invite", "Kişiyi Sil":"Delete person", "Kişi silinsin mi?":"Delete this person?", "Evet, kişiyi sil":"Yes, delete person", "Yönetici seç":"Select manager", "Yönetici yardımcısı seç":"Select assistant manager", "Kulübün kayıtlı ve aktif rehberlerinden birini seçin.":"Select one of the club's registered active guides.", "Görevi devret ve onayla":"Transfer role and confirm", "Yardımcı olarak ata":"Assign as assistant",
  "Sağlık ve Acil Durum Bilgileri":"Health and Emergency Information", "Bilinen sağlık durumu":"Known health condition", "Yok":"None", "Var":"Yes", "Alerjiler":"Allergies", "İlaç":"Medication", "İlacın bulunduğu yer":"Medication location", "Acil durumda kullanılan ilaç":"Medication used in an emergency", "Acil durumda yapılması gereken kısa bilgi":"Brief emergency instructions", "Acil durumda aranacak kişi ve telefon":"Emergency contact and phone", "Kaydet ve katılımı tamamla":"Save and complete application", "Acil durum sağlık kartı":"Emergency health card", "Yalnızca yetkili kullanım":"Authorized use only", "Sağlık durumu":"Health condition", "Acil durum kişisi":"Emergency contact", "Acil durumda yapılacak":"Emergency action", "Acil ilaç / yeri":"Emergency medication / location",
  "18 Ağustos · 08.30":"August 18 · 08:30", "18 Ağustos 2026":"August 18, 2026", "25 Ağustos 2026":"August 25, 2026", "1 Eylül 2026":"September 1, 2026", "2 Ağustos 2026":"August 2, 2026", "Bugün · 09.14":"Today · 09:14", "Bugün · 08.37":"Today · 08:37", "2 gün önce":"2 days ago", "26 kişi":"26 people", "26 kişi çevrimiçi":"26 people online", "184 m önde":"184 m ahead", "92 m arkada":"92 m behind", "3 saniye basılı tut":"Hold for 3 seconds"
});

Object.assign(englishText, {
  "Ana Menü":"Main Menu", "Hızlı işlemler":"Quick actions", "Onay Bekleyen Üyeler":"Pending Members", "Onay bekleyen üyeler":"Pending members", "KULÜP ÜYELİK BAŞVURULARI":"CLUB MEMBERSHIP APPLICATIONS", "Bu kişiler bir yürüyüşe değil, kulübünüze üye olmak için başvurdu. Başvuruyu doğrudan onaylayabilir veya reddedebilirsiniz.":"These people applied to join your club, not a specific hike. You can approve or reject them directly.", "Kulüp üyelik başvurusu":"Club membership application", "Üyeliği Onayla":"Approve membership", "Bekleyen talep kalmadı":"No pending requests", "Tüm kulüp üyelik başvuruları değerlendirildi.":"All club membership applications have been reviewed.",
  "Etkinlik Arşivi":"Event Archive", "GEÇMİŞ KAYITLAR":"PAST RECORDS", "Tamamlanan etkinlikler, katılımcı listesi ve anonim değerlendirmeleriyle birlikte korunur.":"Completed events are retained with participant lists and anonymous reviews.", "Yeni oluşturduğunuz taslakları aşağıdan düzenleyip yayınlayabilirsiniz.":"You can edit and publish your new drafts below.", "Son düzenlenen":"Last edited", "Arşivden yeni taslak":"New draft from archive", "Düzenlenen kopya":"Edited copy", "Yayından kaldırıldı":"Unpublished", "YAYINDAKİ ETKİNLİK":"PUBLISHED EVENT", "KATILIM YÖNETİMİ":"ATTENDANCE MANAGEMENT", "Katılımcılar":"Participants", "Onay ve cevap durumu":"Approval and response status", "Yönetici, “Katılıyorum” diyenleri bu listeden onaylar. PDF'ye yalnızca onaylananlar eklenir.":"The manager approves people who selected “I'm joining” from this list. Only approved participants are included in the PDF.", "Henüz Katılıyorum veya Düşünüyorum cevabı veren kimse yok.":"No one has selected Joining or Maybe yet.", "Yönetici onaylı":"Manager approved", "Düşünüyor":"Maybe", "Kesin katılımcı":"Confirmed participant", "Logolu Katılımcı Listesi PDF":"Branded Participant List PDF", "PDF olarak kaydet / yazdır":"Save / print as PDF",
  "ETKİNLİK FOTOĞRAF ALBÜMÜ":"EVENT PHOTO ALBUM", "Etkinlik fotoğrafları":"Event photos", "Fotoğraf seçme, önizleme ve kapak ayarları bu pencerenin içinde açılır.":"Photo selection, preview and cover settings open in this window.", "Fotoğraf seç ve kapak yap":"Select photo and set as cover", "JPG, PNG veya WebP · En fazla 10 fotoğraf":"JPG, PNG or WebP · Up to 10 photos", "Bu fotoğrafları yayımlama yetkimin ve gerekli katılımcı izinlerinin bulunduğunu onaylıyorum.":"I confirm that I have permission to publish these photos and the required participant consents.", "Henüz fotoğraf eklenmedi. İlk fotoğraf otomatik olarak kapak seçilir.":"No photos added yet. The first photo is automatically selected as the cover.", "Kapak fotoğrafı katılımcı kartında ve etkinlik detayında görünür. Fotoğraflar etkinlikle birlikte arşivde korunur.":"The cover photo appears on the participant card and event details. Photos are retained with the archived event.", "Fotoğrafları tamamla":"Finish photos", "Fotoğraf üzerinde sağa veya sola kaydırın":"Swipe left or right on the photo", "Sağa–sola kaydır":"Swipe left–right", "Önceki fotoğraf":"Previous photo", "Sonraki fotoğraf":"Next photo", "Fotoğraf albümünü kapat":"Close photo album", "Haritayı kapat":"Close map", "GÜZERGÂH ÖN İZLEMESİ":"ROUTE PREVIEW", "Haritada gör":"View on map", "Rota hazır":"Route ready", "GPX doğrulandı":"GPX verified",
  "Bu etkinliğe katılacak mısın?":"Will you join this event?", "Seçimini etkinlik gününe kadar değiştirebilirsin.":"You can change your choice until the event date.", "Yanıtın kaydedildi ve kulübe iletildi.":"Your response was saved and sent to the club.", "Katılım onayı bekliyor":"Attendance approval pending", "Katılımın onaylandı":"Your attendance is approved", "Katılımın iptal edildi · Kulübe bildirildi":"Your attendance was cancelled · Club notified", "Kontenjan doldu · Yeni katılım ve yönetici onayı kapatıldı.":"Capacity reached · New attendance and manager approvals are closed.", "Katılım çakışması":"Schedule conflict", "Önce diğer etkinlikteki yanıtınızı değiştirebilirsiniz.":"Change your response to the other event first.", "Şu anda yayında etkinlik yok.":"There are currently no published events.", "Bu etkinlik henüz yayında değil · Başvuru yapılamaz":"This event is not published yet · Applications are unavailable", "ETKİNLİK KATILIM ÜCRETİ":"EVENT PARTICIPATION FEE", "Ücretsiz":"Free", "Bu etkinlik için katılım ücreti alınmıyor.":"There is no participation fee for this event.", "Ödeme etkinlik sonunda kulübe elden yapılır. Uygulama içinden ödeme alınmaz.":"Payment is made to the club in cash at the end of the event. No in-app payment is collected.",
  "KULÜBÜNDEN HABERLER":"NEWS FROM YOUR CLUB", "Kulüp davetlerini, etkinlik duyurularını ve mesajları burada görebilirsin.":"You can view club invitations, event announcements and messages here.", "DUYURU GEÇMİŞİ":"ANNOUNCEMENT HISTORY", "Duyuruları okundu yap":"Mark announcements as read", "Duyuruyu gönder →":"Send announcement →", "Mesajı alacak":"Recipient", "Gönderilen mesajlar":"Sent messages", "Gönderildi":"Sent", "Etkinliği aç →":"Open event →", "KULÜP DUYURUSU":"CLUB ANNOUNCEMENT", "KATILIM TEYİDİ":"ATTENDANCE CONFIRMATION", "Katılımın teyit edildi":"Attendance confirmed",
  "Bölgeye göre kulüp ara":"Search clubs by location", "Bulunduğun bölgedeki kulüpleri ülke, il ve ilçe seçerek bul.":"Find clubs in your area by selecting country, province and district.", "Seçimler sırayla açılır":"Selections unlock in order", "İl":"Province", "İl seçin":"Select province", "İlçe seçin":"Select district", "Bu bölgede kayıtlı kulüp bulunamadı":"No registered clubs found in this area", "Farklı bir ilçe seçerek tekrar arayabilirsin.":"Try again with a different district.",
  "Ana menüye dön":"Back to main menu", "Etkinliklere dön":"Back to events", "Kulüp paneline dön":"Back to club dashboard", "Bildirimlere dön":"Back to notifications", "Artçı görünümü · Rotayı yalnızca ana rehber başlatabilir":"Sweep view · Only the lead guide can start the route", "Ana Rehber":"Lead Guide", "Artçı Rehber":"Sweep Guide", "ARTÇI":"SWEEP", "Artçı:":"Sweep:", "Atanmadı":"Not assigned", "Artçı seçin":"Select a sweep guide", "İlerleme":"Progress", "Ort. hız":"Avg. speed", "Ort. toplam süre":"Est. total duration", "İrtifa":"Elevation", "Seçilen sınır":"Selected limit", "Son konum şimdi":"Last location now", "m · Son konum şimdi":"m · Last location now",
  "Güvenlik ve SOS bildirimleri":"Safety and SOS notifications", "Zorunlu · Aktif yürüyüş güvenliği için kapatılamaz":"Required · Cannot be disabled during active hike safety", "Etkinlik, davet ve kulüp duyuruları":"Events, invitations and club announcements", "Bildirim ayarlarından yönetilebilir":"Manage in notification settings", "Tanıtım ve WhatsApp mesajları":"Promotional and WhatsApp messages", "İsteğe bağlı · Açık Rıza ve İzinler bölümünden yönetilir":"Optional · Manage under Consent and Permissions",
  "Uygulamanın amacı":"Purpose of the app", "ConnectTrail; kulüp, rehber ve katılımcıların yürüyüş organizasyonu, rota paylaşımı ve grup güvenliği süreçlerini destekler.":"ConnectTrail supports hike organization, route sharing and group safety for clubs, guides and participants.", "Kullanıcı sorumlulukları":"User responsibilities", "Kullanıcılar doğru bilgi vermek, güvenlik talimatlarına uymak ve hesaplarını korumakla; kulüp ve rehberler etkinlik bilgilerinin doğruluğunu gözetmekle sorumludur.":"Users are responsible for providing accurate information, following safety instructions and protecting their accounts; clubs and guides are responsible for the accuracy of event information.", "GPS ve güvenlik sınırı":"GPS and safety limitations", "GPS, pil, hız, irtifa ve rota bilgileri yardımcı niteliktedir ve bağlantı koşullarından etkilenebilir. Uygulama profesyonel arama-kurtarma veya acil yardım hizmetinin yerine geçmez.":"GPS, battery, speed, elevation and route information are assistive and may be affected by connectivity. The app does not replace professional search-and-rescue or emergency services.", "Beta ve ücretli hizmetler":"Beta and paid services", "Beta özellikleri değişebilir. Abonelik, ücret, iptal ve iade koşulları ücretli sürümden önce ayrıca yayımlanacaktır.":"Beta features may change. Subscription, pricing, cancellation and refund terms will be published before the paid release.", "Ad-soyad, telefon, T.C. kimlik numarası, profil fotoğrafı, kulüp üyeliği ve etkinlik yanıtları hesap ve organizasyon süreçleri için işlenir.":"Name, phone, national ID, profile photo, club membership and event responses are processed for account and organizational purposes.", "Canlı konum, GPS izi, pil seviyesi, hız, irtifa ve rota verileri yürüyüş güvenliği, rota kaydı ve olay incelemesi amaçlarıyla kullanılır.":"Live location, GPS track, battery level, speed, elevation and route data are used for hike safety, route recording and incident review.", "Veriler rol ve ihtiyaçla sınırlı olarak kulüp yöneticisi, atanmış rehber ve artçı rehberle paylaşılır. Teknik hizmet sağlayıcıları kesinleştiğinde adları ve aktarım koşulları burada açıklanacaktır.":"Data is shared with the club manager, assigned guide and sweep guide only as required by their roles. Technical providers and transfer terms will be disclosed when finalized.", "Kesin veri sorumlusu unvanı, sunucu ülkesi ve saklama süreleri ticari sürümden önce tamamlanacaktır.":"The final data controller identity, server country and retention periods will be completed before commercial release.", "İşleme amaçları":"Processing purposes", "Üyelik, etkinlik yönetimi, katılımcı güvenliği, acil durum iletişimi, hukuki yükümlülükler ve hizmet kalitesinin geliştirilmesi.":"Membership, event management, participant safety, emergency communication, legal obligations and service improvement.", "Aktarım":"Transfers", "Yetkili kulüp ve rehberler ile gerekli teknik sağlayıcılara amaçla sınırlı ve güvenlik önlemleriyle aktarım yapılabilir.":"Data may be transferred to authorized clubs, guides and required technical providers for limited purposes with security safeguards.", "Haklarınız":"Your rights", "Bilgi isteme, düzeltme, silme veya yok etme talep etme, aktarılan kişileri öğrenme ve kanuni şartlarda itiraz etme haklarına sahipsiniz.":"You may request information, correction, deletion or destruction, learn who received your data and object where permitted by law.", "Taslak beta metnidir. Veri sorumlusunun resmî unvanı ve başvuru adresi kesinleştiğinde güncellenecektir.":"This is a beta draft. It will be updated when the official data controller name and contact address are finalized.", "Beta metinleri · Son güncelleme: 9 Ağustos 2026":"Beta texts · Last updated: August 9, 2026",
  "Sağlık bilgilerimin yürüyüş güvenliği amacıyla işlenmesine izin veriyorum.":"I consent to the processing of my health information for hike safety.", "Acil durumda sağlık görevlileriyle paylaşılmasına izin veriyorum.":"I consent to sharing it with emergency medical personnel when necessary.", "Katılım başvurusunu tamamlamak için bilgilerini kaydet. Bu bilgiler normal katılımcı listesinde ve PDF'de gösterilmez.":"Save your information to complete the application. It is not shown in the regular participant list or PDF.", "Bu görüntüleme kişi, zaman ve etkinlik bilgisiyle erişim kaydına işlendi.":"This view was logged with the person, time and event information.", "Yalnızca yetkili kullanım":"Authorized use only",
  "Değerlendirmeler anonim saklanır":"Reviews are stored anonymously", "Katılımcı isimleri gösterilmez. Her onaylı katılımcı, tamamlanan etkinliği yalnızca bir kez değerlendirebilir.":"Participant names are not shown. Each approved participant can review a completed event only once.", "Henüz değerlendirme yapılmadı":"No reviews yet", "Onaylı katılımcıların anonim değerlendirmeleri burada görünecek.":"Anonymous reviews from approved participants will appear here.", "126 doğrulanmış değerlendirme":"126 verified reviews", "anonim değerlendirme":"anonymous reviews", "Görüş ve önerin":"Comments and suggestions", "(isteğe bağlı)":"(optional)",
  "Hesap silme talebi oluşturulsun mu?":"Create an account deletion request?", "Aktif başvurularınız iptal edilir. Yasal olarak saklanması gereken kayıtlar süreleri dolunca silinir.":"Your active applications will be cancelled. Records required by law will be deleted when their retention periods expire.", "Hesabınız kalıcı olarak silinsin mi?":"Permanently delete your account?", "Bu işlem geri alınamaz. Hesabınız, kulüp üyelikleriniz, etkinlik yanıtlarınız, sağlık/konum kayıtlarınız ve fotoğraflarınız silinir. Sahibi olduğunuz kulüpte başka aktif üye varsa silme işlemi engellenir.":"This cannot be undone. Your account, club memberships, event responses, health/location records and photos will be deleted. Deletion is blocked if a club you own has other active members.", "Hesabımı kalıcı olarak sil":"Permanently delete my account", "Siliniyor…":"Deleting…", "Şifrenizi doğrulayın":"Verify your password", "Hesap şifreniz":"Your account password", "Hesabınızı silmek için şifrenizi girin.":"Enter your password to delete your account.", "Şifre hatalı. Hesabınız silinmedi.":"Incorrect password. Your account was not deleted.", "Çok fazla hatalı şifre denemesi. Lütfen bir süre sonra tekrar deneyin.":"Too many incorrect password attempts. Please try again later.", "Hesap ve etkinlik verilerinizin özeti":"Summary of your account and event data", "Taşınabilir kopya hazırlanır":"A portable copy will be prepared", "Saklanması zorunlu olmayan kayıtlar silinir":"Records not required to be retained will be deleted", "Üyelikleri ve kişisel verileri silme talebi":"Request deletion of memberships and personal data", "Süre dolduğunda konum kayıtları otomatik silinir. Etkinlik raporları korunur.":"Location records are deleted automatically when the period ends. Event reports are retained.", "Konum bilgileri yalnızca yürüyüş güvenliği ve olay incelemesi amacıyla kullanılır.":"Location data is used only for hike safety and incident review.",
  "Tekrar davet gönder":"Resend invitation", "Kişi silme yetkisi yalnızca kulüp yöneticisindedir.":"Only the club manager can delete a person.", "Etkinlik iptali ve yetki değişikliğinde tekrar onay ister.":"Requires confirmation for event cancellation and permission changes.", "Giriş sırasında telefona doğrulama kodu gönderilir.":"A verification code is sent to your phone during sign-in.", "İstanbul · Şimdi aktif":"Istanbul · Active now", "İstanbul · 2 gün önce":"Istanbul · 2 days ago", "30 gün":"30 days", "7 gün":"7 days", "90 gün":"90 days", "Şimdi kaydetme":"Not now", "GPX yükleyin veya kayıtlı parkuru çağırın.":"Upload a GPX file or choose a saved route.", "Henüz kaydedilmiş parkur yok.":"No saved routes yet."
});

Object.assign(englishText, {
  "Etkinlik hakkında":"About the event", "Ballıkayalar Kanyonu boyunca doğayla iç içe, orta zorlukta bir parkur. Rehber ve artçı eşliğinde güvenli grup yürüyüşü yapılacaktır.":"A moderate route through the natural landscape of Ballıkayalar Canyon, with a guide and sweep for a safe group hike.", "Kulübünüzdeki bütün katılımcılara tek seferde mesaj gönderin.":"Send one message to all participants in your club.", "T.C. KİMLİK NUMARASI":"NATIONAL ID NUMBER", "Anonim katılımcı ·":"Anonymous participant ·", "Değişiklikleri kaydet":"Save changes", "Güvenlik durumu":"Security status", "Katılımın teyit edildi":"Attendance confirmed", "Onaylandı":"Approved", "Yanıtın kaydedildi ve kulübe iletildi.":"Your response was saved and sent to the club.", "Sağlık bilgisi mevcut":"Health information available", "fotoğraf":"photos", "katılımcı":"participants", "katılımcıya ulaştı":"participants reached", "kişi":"people", "kişi ·":"people ·", "onaylı":"approved", "yayında":"published", "etkinliğinden oluşturuldu":"created from event", "GPX doğrulandı":"GPX verified", "Yalnızca yetkili kullanım":"Authorized use only",
  "Ayrıntıları kapat":"Close details", "Canlı yürüyüş menüsü":"Live hike menu", "Duyuruyu gönderelim mi?":"Send this announcement?", "Etkinlik arşivini kapat":"Close event archive", "Parkur arşivini kapat":"Close route archive", "Etkinlik ayrıntıları":"Event details", "Etkinlik ayrıntısını aç":"Open event details", "Katılım durumu":"Attendance status", "Kullanıcı bilgileri":"User details", "Profil fotoğrafı önizlemesi":"Profile photo preview", "Profil yönetimi bölümleri":"Profile management sections", "Yönetici görevlendir":"Assign manager", "Yürüyüş rota önizlemesi":"Hike route preview", "Kayhan Kopar rehber profil fotoğrafı":"Kayhan Kopar guide profile photo", "Selin Kaya artçı profil fotoğrafı":"Selin Kaya sweep profile photo", "Selin Kaya · Artçı":"Selin Kaya · Sweep", "Diğer alerji":"Other allergy", "Diğer — kısa açıklama":"Other — brief description", "Kısa açıklama (isteğe bağlı)":"Brief description (optional)", "Kulübe yardımcı olacak kısa bir görüş yazabilirsin...":"Write a short comment that may help the club…", "Örn. Ayşe Yılmaz":"e.g. Ayşe Yılmaz", "Örn. Kadıköy":"e.g. Kadıköy", "Örn. İstanbul":"e.g. Istanbul", "Örn. Pazar yürüyüşü hakkında":"e.g. About Sunday's hike", "2 sa 18 dk · 26 katılımcı · Aktif SOS yok. Katılımcıların canlı ekranı kapanacak ve konum paylaşımı duracak.":"2 hr 18 min · 26 participants · No active SOS. Participant live screens will close and location sharing will stop."
});

Object.assign(englishText, {
  "Ad soyad ve telefon numarası boş bırakılamaz":"Name and phone number cannot be empty", "Ad soyad ve telefon numarasını doldurun":"Enter the name and phone number", "Ana rehber ve artçı farklı kişiler olmalı":"Lead guide and sweep guide must be different people", "Anonim değerlendirmeniz etkinlik arşivine kaydedildi":"Your anonymous review was saved to the event archive", "Bu kişiyi silmeden önce yönetici görevini başka bir rehbere devredin":"Transfer the manager role to another guide before deleting this person", "Bu telefon numarası zaten kayıtlı":"This phone number is already registered", "Bu yürüyüşü daha önce değerlendirdiniz":"You have already reviewed this hike", "Canlı yürüyüş ekranı yalnızca etkinliğe atanmış rehberde açılır":"The live hike screen is available only to the guide assigned to the event", "Değişiklikler kaydedilemedi · Fotoğrafı küçültüp yeniden deneyin":"Changes could not be saved · Reduce the photo size and try again", "Değişiklikler ve ücret bilgisi kaydedildi · Arşivde en üste taşındı":"Changes and fee details saved · Moved to the top of the archive", "Diğer tüm cihazlardaki oturumlar kapatıldı":"Signed out on all other devices", "Duyuru başlığı ve mesajı yazılmalı":"Enter an announcement title and message", "Duyuru okundu olarak işaretlendi":"Announcement marked as read", "Etkinlik adı, tarih ve buluşma noktasını tamamlayın":"Complete the event name, date and meeting point", "Etkinlik bilgileri ve ücreti yeni taslağa aktarıldı · Tarih ve görevlileri seçin":"Event details and fee copied to the new draft · Select the date and team", "Etkinlik bilgisi kontrol edilemedi · Lütfen etkinliği yeniden seçin":"Event details could not be verified · Select the event again", "Etkinlik değişiklikleri ve ücret bilgisi kaydedildi":"Event changes and fee details saved", "Etkinlik hava koşulları nedeniyle iptal edildi · Katılımcılara bildirim gönderildi":"Event cancelled due to weather · Participants notified", "Etkinlik için en fazla 10 tanıtım fotoğrafı eklenebilir":"You can add up to 10 event photos", "Etkinlik kontenjanı dolu · Yeni katılım kapatıldı":"Event is full · New attendance is closed", "Etkinlik kontenjanı dolu · Yeni katılımcı onaylanamaz":"Event is full · No new participants can be approved", "Etkinlik kontenjanı dolu · Yeni onay kapatıldı":"Event is full · New approvals are closed", "Etkinlik saatleri çakışıyor · Katılım kaydedilmedi":"Event times overlap · Attendance was not saved", "Etkinlik yayın durumu doğrulanamadı · Lütfen tekrar deneyin":"Publication status could not be verified · Try again", "Fotoğraf albümden kaldırıldı":"Photo removed from the album", "Fotoğraf açılamadı, başka bir fotoğraf deneyin":"Photo could not be opened; try another photo", "Fotoğraf en fazla 5 MB olabilir":"Photo size can be up to 5 MB", "Fotoğraf hazır · Kaydet düğmesine dokunun":"Photo ready · Tap Save", "Fotoğraf kaldırılamadı":"Photo could not be removed", "Fotoğraf okunamadı, lütfen yeniden deneyin":"Photo could not be read; try again", "Görsel en fazla 5 MB olabilir":"Image size can be up to 5 MB", "Güvenlik ayarı kaydedildi":"Security setting saved", "Hesap silme talebi alındı · Kimlik doğrulaması beklenecek":"Account deletion request received · Identity verification required", "Katılımcı durumu kaydedilemedi":"Participant status could not be saved", "Kişi silme işlemini yalnızca kulüp yöneticisi yapabilir":"Only the club manager can delete a person", "Konum geçmişini silme talebi alındı":"Location history deletion request received", "Konum paylaşımı yalnızca canlı yürüyüşte açık":"Location sharing is enabled only during a live hike", "Kulübün profil ve adres bilgileri kaydedildi":"Club profile and address details saved", "Kulüp adı, ülke, şehir ve ilçe bilgileri girilmelidir":"Club name, country, city and district are required", "Kulüp profil resmi güncellendi":"Club profile image updated", "Kulüp profil resmi kaldırıldı":"Club profile image removed", "Kulüp yönetimine yalnızca doğrulanmış kulüp yetkisiyle geçilebilir":"Only verified club managers can access club management", "Lütfen bir fotoğraf seçin":"Select a photo", "Lütfen sağlık durumu için Yok veya Var seçin":"Select None or Yes for health condition", "Lütfen yalnızca fotoğraf dosyası seçin":"Select an image file only", "MacBook oturumu kapatıldı":"MacBook session signed out", "PDF için onaylı katılımcı bulunmuyor":"No approved participants available for the PDF", "PDF penceresi açılamadı · Açılır pencereye izin verin":"PDF window could not be opened · Allow pop-ups", "Profil sayfasını yalnızca kulüp yöneticisi açabilir":"Only the club manager can open the profile page", "Sağlık bilgisini kaydetmek için işleme izni gerekli":"Processing consent is required to save health information", "Sağlık formu kaydedilmedi · Katılım başvurusu oluşturulmadı":"Health form was not saved · Attendance application was not created", "Tüm duyurular okundu olarak işaretlendi":"All announcements marked as read", "Uygulama daveti oluşturuldu · SMS bağlantısı gönderime hazır":"App invitation created · SMS link ready to send", "Veri indirme talebi alındı":"Data download request received", "Veri özetiniz hazırlanıyor":"Your data summary is being prepared", "Yalnızca yayındaki etkinlik başlatılabilir":"Only a published event can be started", "Yayında etkinlik bulunmuyor":"No published events found", "Yeni davet bağlantısı gönderime hazır":"New invitation link ready to send", "Yeni etkinlik yayınlandı · Eski kayıt arşivde korundu":"New event published · Previous record retained in archive", "Yeni şifre en az 8 karakter olmalı":"New password must be at least 8 characters", "Yeni şifreler birbiriyle eşleşmiyor":"New passwords do not match", "Yönetici ve yönetici yardımcısı farklı kişiler olmalı":"Manager and assistant manager must be different people", "Yürüyüş tamamlandı · Canlı konum paylaşımı kapatıldı":"Hike completed · Live location sharing stopped", "Önce Etkinlikler bölümünden bugünkü etkinliği açıp seçin":"Open and select today's event from Events first", "Önce etkinlik adını yazın":"Enter the event name first", "İzin tercihiniz kaydedildi":"Permission preference saved", "Şifre başarıyla değiştirildi":"Password changed successfully", "Şifre değiştirme bağlantısı gönderildi":"Password reset link sent"
});

Object.assign(englishText, {
  "Tamamladığınız yürüyüşlerin rotalarını kişisel arşivinize kaydedebilirsiniz.":"You can save routes from completed hikes to your personal archive.", "Rotayı arşivime kaydet":"Save route to my archive", "Arşivimde":"Saved", "Kişisel parkur arşivim":"My personal route archive", "Kaydettiğiniz rotalar yalnızca sizin profilinizde görünür.":"Saved routes are visible only in your profile.", "Henüz kişisel arşivinize rota kaydetmediniz.":"You have not saved any routes to your personal archive yet.", "Bu rota zaten kişisel arşivinizde":"This route is already in your personal archive", "Rota kişisel arşivinize kaydedildi":"Route saved to your personal archive"
});

Object.assign(englishText, {"Haritayı kuzeye hizala":"Align map to north", "Kuzey yukarı":"North up", "Harita katmanları":"Map layers", "Harita katmanı seç":"Select map layer", "Katmanlar":"Layers", "Standart":"Standard", "Uydu":"Satellite", "Arazi":"Terrain", "Çevrimdışı":"Offline", "Rota Fotoğrafları":"Route Photos", "Rotada fotoğraf çek":"Take a route photo", "Fotoğraf":"Photo", "Kaydediliyor":"Saving", "Fotoğraf konumu yalnızca yürüyüş sırasında kaydedilebilir":"Photo location can only be saved during a hike", "Fotoğraf koordinatıyla rotaya kaydedildi":"Photo saved to the route with coordinates", "Fotoğraf koordinatıyla cihazda kaydedildi · Bağlantı gelince gönderilecek":"Photo saved on device with coordinates · It will upload when connected", "Konum alınamadı · GPS iznini açıp fotoğrafı yeniden çekin":"Location unavailable · Enable GPS permission and retake the photo", "Rota fotoğrafı silindi":"Route photo deleted", "Fotoğrafı kapat":"Close photo", "ROTA FOTOĞRAFI":"ROUTE PHOTO", "Koordinat":"Coordinates", "GPS doğruluğu":"GPS accuracy", "Yükseklik":"Elevation", "Çekim zamanı":"Capture time", "Rota arşivine gönderildi":"Sent to route archive", "Cihazda bekliyor · Bağlantı gelince gönderilecek":"Stored on device · Will upload when connected", "Fotoğrafı sil":"Delete photo"});
Object.assign(englishText, {"Harita yakınlaştırma kontrolleri":"Map zoom controls", "Haritayı yakınlaştır":"Zoom in", "Haritayı uzaklaştır":"Zoom out", "Konumuma merkezle":"Center on my location", "Harita konumunuza merkezlendi":"Map centered on your location"});
Object.assign(englishText, {"Sosyal Medya":"Social Media","Instagram hesabı":"Instagram account","Facebook sayfası":"Facebook page","ETKİNLİK TANITIMI":"EVENT PROMOTION","Sosyal medya afişi":"Social media poster","Yayındaki etkinliğin bilgileri otomatik yerleştirilir. Afişi telefona kaydedin veya paylaşım menüsünden Instagram ve Facebook'a gönderin.":"The published event details are added automatically. Save the poster to your phone or send it to Instagram and Facebook from the share menu.","Yayında etkinlik bulunmuyor":"No published event","Önce Etkinlik bölümünden bir yürüyüş yayınlayın. Yayınlandığında bilgileri burada otomatik görünecek.":"Publish a hike from Events first. Its details will appear here automatically.","Aktif etkinlik":"Active event","Görsel ölçüsü":"Image size","Hikâye · 9:16":"Story · 9:16","Gönderi · 4:5":"Post · 4:5","CANLI ETKİNLİK VERİSİ":"LIVE EVENT DATA","Afişi hazırla":"Create poster","Afiş hazırlanıyor…":"Creating poster…","Telefona kaydet":"Save to phone","Instagram / Facebook'ta paylaş":"Share on Instagram / Facebook","Instagram veya Facebook uygulaması yüklüyse telefonun paylaşım ekranında seçebilirsiniz.":"If Instagram or Facebook is installed, select it from your phone's share sheet.","Afiş oluşturmak için yayında bir etkinlik bulunmuyor":"No published event is available for creating a poster","Sosyal medya afişi hazırlandı":"Social media poster is ready","Afiş hazırlanamadı · Lütfen yeniden deneyin":"The poster could not be created · Please try again","Görsel indirildi · Instagram veya Facebook'ta paylaşabilirsiniz":"Image downloaded · You can share it on Instagram or Facebook"});
Object.assign(englishText,{"Afişte kullanılacak fotoğraflar":"Photos used in the poster","Seçmek veya kaldırmak için fotoğrafa dokunun":"Tap a photo to select or remove it","Bu etkinliğe henüz fotoğraf eklenmemiş.":"No photos have been added to this event yet.","Afiş için en fazla 2 fotoğraf seçebilirsiniz":"You can select up to 2 photos for the poster"});
Object.assign(englishText,{"KATILIM DURUMUN":"YOUR ATTENDANCE STATUS","Katılımınız onaylandı":"Your attendance is approved","✓ Katılımın onaylandı":"✓ Your attendance is approved","✓ Değerlendirildi":"✓ Reviewed","★ Değerlendirildi":"★ Reviewed"});
Object.assign(englishText,{"Değerlendirmeler anonimdir":"Reviews are anonymous","Organizasyon":"Organization","Rehber ve artçı":"Guide and sweep","Parkur uygunluğu":"Route suitability","Genel memnuniyet":"Overall satisfaction","Henüz yazılı yorum yok.":"No written comments yet.","Henüz değerlendirme yapılmadı":"No reviews yet","Onaylı katılımcıların anonim değerlendirmeleri burada görünecek.":"Anonymous reviews from approved participants will appear here.","Etkinliği aç →":"Open event →","Etkinlik iptal edildi":"Event cancelled","Bu etkinlik artık yayında değil":"This event is no longer published","ARŞİV KAYDI":"ARCHIVE RECORD","Etkinlik arşivine dön":"Back to event archive","Etkinliklere dön":"Back to events","Buluşma":"Meeting point","Etkinlik kaydı":"Event record"});
Object.assign(englishText,{"ETKİNLİK İPTALİ":"EVENT CANCELLATION","Etkinlik iptal edilsin mi?":"Cancel this event?","İptal nedeni":"Cancellation reason","Hava koşulları":"Weather conditions","Başka neden":"Other reason","İptal nedenini yazın":"Enter the cancellation reason","Katılımcılara gönderilecek mesajda bu neden aynen gösterilecek.":"This reason will appear exactly as written in the message sent to participants.","Evet, etkinliği iptal et ve bildir":"Yes, cancel event and notify","Etkinlik iptal edilecek ve neden tüm katılımcılara uygulama bildirimi olarak gönderilecek.":"The event will be cancelled and the reason will be sent to all participants as an in-app notification.","İptal nedeni belirtilmelidir":"A cancellation reason is required","Belirtilmedi":"Not specified"});
Object.assign(englishText,{"Etkinlik fotoğraf arşivi":"Event photo archive","Katılımcı ve rehberlerin yürüyüşte çektiği fotoğraflar":"Photos taken by participants and guides during the hike","Henüz etkinlik fotoğrafı yok":"No event photos yet","Yayın kapağını seçin":"Select the publication cover","Kapak":"Cover","Fotoğraf etkinliğin yayın kapağı olarak seçildi":"The photo was selected as the event cover","Düzenlemeden vazgeçildi · Eski arşiv kaydı geri getirildi":"Editing cancelled · The original archive record was restored","Fotoğraf koordinatıyla etkinlik arşivine gönderildi":"Photo sent to the event archive with its coordinates","Fotoğraf koordinatıyla cihazda kaydedildi · Gönderim bekliyor":"Photo saved on the device with its coordinates · Upload pending"});
Object.assign(englishText,{"Yürüyüş süresi":"Hike duration","Saat":"Hours","Kontenjan":"Capacity"});
Object.assign(englishText,{
  "Onay bekleniyor":"Awaiting approval",
  "Onay bekleyenler":"Pending approvals",
  "Bekleyen başvuru kalmadı":"No pending applications",
  "Katılım onayı bekliyor":"Awaiting attendance approval",
  "Yanıtın kaydedildi ve kulübe iletildi.":"Your response was saved and sent to the club."
});

const turkishText: Record<string,string> = Object.fromEntries(
  Object.entries(englishText).map(([turkish,english])=>[english,turkish])
);

function translateUiMessageToTurkish(message:string) {
  if(turkishText[message])return turkishText[message];
  const decorated=message.match(/^([^\p{L}\p{N}]+)(.+)$/u);
  if(decorated&&turkishText[decorated[2]])return `${decorated[1]}${turkishText[decorated[2]]}`;
  return message;
}

function translateUiMessage(message:string) {
  if (englishText[message]) return englishText[message];
  const decorated=message.match(/^([^\p{L}\p{N}]+)(.+)$/u);
  if(decorated&&englishText[decorated[2]])return `${decorated[1]}${englishText[decorated[2]]}`;
  return message
    .replace(/^Bu rota yalnızca etkinlik günü \((.+)\) başlatılabilir$/, "This route can only be started on the event date ($1)")
    .replace(/^Rotayı yalnızca atanmış ana rehber (.+) başlatabilir$/, "Only the assigned lead guide $1 can start the route")
    .replace(/^Rota başladı · (\d+) katılımcıya bildirim gönderildi$/, "Route started · $1 participants notified")
    .replace(/^Duyuru (\d+) katılımcıya gönderildi$/, "Announcement sent to $1 participants")
    .replace(/^(.+) ve parkur yönü etkinliğe yüklendi$/, "$1 and route direction added to the event")
    .replace(/^(\d+) onaylı katılımcı için PDF ayrı sayfada hazırlandı$/, "PDF prepared on a separate page for $1 approved participants")
    .replace(/^(.+) onaylandı ve bildirildi · Kontenjan doldu, diğer (\d+) kişiye bilgi verildi$/, "$1 approved and notified · Capacity reached; $2 others informed")
    .replace(/^(.+) onaylandı ve katılım bildirimi gönderildi · (\d+)\/(\d+)$/, "$1 approved and attendance notification sent · $2/$3")
    .replace(/^(\d+) fotoğraf etkinliğe ve arşive kaydedildi$/, "$1 photos saved to the event and archive")
    .replace(/^Fotoğraf yüklenemedi · (.+)$/, "Photo upload failed · $1")
    .replace(/^(.+) katılım listesine alınmadı$/, "$1 was not added to the attendance list")
    .replace(/^Etkinlik iptal edildi · Neden: (.+) · Katılımcılara uygulama bildirimi gönderildi$/, (_,reason)=>`Event cancelled · Reason: ${englishText[reason]||reason} · In-app notification sent to participants`)
    .replace(/^(.+) etkinliği iptal edildi\. İptal nedeni: (.+)\.$/, (_,eventName,reason)=>`${eventName} was cancelled. Cancellation reason: ${englishText[reason]||reason}.`)
    .replace(/^(\d+) kişi oy kullandı · (\d+) katılımcı$/, "$1 people voted · $2 participants")
    .replace(/^(\d+) kişi oy kullandı$/, "$1 people voted")
    .replace(/^(\d+) katılımcıya “(.+)” teyidi gönderildi$/, "Confirmation for “$2” sent to $1 participants")
    .replace(/^(.+) kulübüne üyelik talebiniz gönderildi$/, "Your membership request was sent to $1")
    .replace(/^(.+) kullanıcı listesinden silindi$/, "$1 was removed from the user list")
    .replace(/^(\d+) kişi$/, "$1 people")
    .replace(/^(\d+) fotoğraf$/, "$1 photos")
    .replace(/^(\d+) değerlendirme$/, "$1 reviews")
    .replace(/^(\d+) kulüp üyelik başvurusu · İncele →$/, "$1 club membership applications · Review →")
    .replace(/^(\d+) kayıt bulundu$/, "$1 records found")
    .replace(/^(\d+) arşiv kaydı$/, "$1 archived records")
    .replace(/^(.+) · (.+) · (.+)\. Etkinlik ayrıntılarını inceleyip katılım durumunuzu bildirebilirsiniz\.$/, "$1 · $2 · $3. View the event details and submit your attendance status.")
    .replace(/^(.+) yürüyüşüne katılımınız onaylanmıştır\. Etkinlik ayrıntılarını uygulamadan görebilirsiniz\.$/, "Your attendance for $1 has been approved. You can view the event details in the app.")
    .replace(/^★ Değerlendirildi( · .+)?$/, "★ Reviewed$1")
    .replace(/^(\d+) taslak$/, "$1 drafts")
    .replace(/ · (\d+) katılımcı$/, " · $1 participants")
    .replace(/ katılımcıya bildirim gönderildi$/, " participants were notified")
    .replace(/ kulübe gönderildi$/, " clubs updated")
    .replace(/ tamamlandı · Katılımcı ekranından kaldırıldı ve arşive taşındı$/, " completed · Removed from the participant screen and archived");
}

const originalTextByNode = new WeakMap<Node,string>();

function LanguageControl({language,onChange,inline=false}:{language:Language;onChange:(language:Language)=>void;inline?:boolean}) {
  return <div className={`language-control${inline?" language-control-inline":""}`} role="group" aria-label="Dil / Language"><button className={language==="tr"?"active":""} onClick={()=>onChange("tr")} aria-pressed={language==="tr"}>TR</button><button className={language==="en"?"active":""} onClick={()=>onChange("en")} aria-pressed={language==="en"}>EN</button></div>;
}

function PageLanguage({language}:{language:Language}) {
  useEffect(()=>{
    document.documentElement.lang=language;
    const translatedText=(source:string)=>{const trimmed=source.trim();const english=translateUiMessage(trimmed);return english!==trimmed?source.replace(trimmed,english):source};
    const turkishTextFor=(source:string)=>{const trimmed=source.trim();const turkish=translateUiMessageToTurkish(trimmed);return turkish!==trimmed?source.replace(trimmed,turkish):source};
    const translate=()=>{
      const root=document.querySelector("main");if(!root)return;
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node:Node|null;
      while((node=walker.nextNode())){
        const element=node.parentElement;if(!element||element.closest(".language-control")||["SCRIPT","STYLE"].includes(element.tagName))continue;
        const current=node.textContent||"";let original=originalTextByNode.get(node);
        if(original===undefined){original=language==="tr"?turkishTextFor(current):current;originalTextByNode.set(node,original)}
        else{const knownEnglish=translatedText(original);if(current!==original&&current!==knownEnglish){original=current;originalTextByNode.set(node,original)}}
        const next=language==="en"?translatedText(original):turkishTextFor(original);if(node.textContent!==next)node.textContent=next;
      }
      root.querySelectorAll<HTMLElement>("[placeholder],[title],[aria-label]").forEach(el=>{(["placeholder","title","aria-label"] as const).forEach(attr=>{
        const value=el.getAttribute(attr);if(!value)return;const key=`i18n${attr.replace(/(^|-)(\w)/g,(_,a,b)=>b.toUpperCase())}Original`;const data=el.dataset as Record<string,string>;let saved=data[key];
        if(!saved){saved=value;data[key]=saved}else{const knownEnglish=translateUiMessage(saved);if(value!==saved&&value!==knownEnglish){saved=value;data[key]=saved}}
        el.setAttribute(attr,language==="en"?translateUiMessage(saved):translateUiMessageToTurkish(saved));
      })});
    };
    translate();const observer=new MutationObserver(translate);observer.observe(document.body,{subtree:true,childList:true,characterData:true});return()=>observer.disconnect();
  },[language]);return null;
}
function useEventGuideOptions(){
  const [guideOptions,setGuideOptions]=useState<EventGuideOption[]>([]);
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      const current=currentProfileName().trim();
      let saved:Guide[]=[];
      try{const value=JSON.parse(appStorage.getItem("patikayolcusu-guides")||"[]");if(Array.isArray(value))saved=value}catch{}
      try{
        const response=await apiFetch("/api/club-data",{cache:"no-store"});
        if(response.ok){
          const data=await response.json() as {guides?:Guide[];members?:Guide[]};
          if(active){
            const guides=Array.isArray(data.guides)?data.guides:[];
            const members=Array.isArray(data.members)?data.members:[];
            setGuideOptions(buildEventGuideOptions(current,guides,members));
          }
          return;
        }
      }catch{}
      if(active)setGuideOptions(buildEventGuideOptions(current,saved,saved.filter(guide=>guide.clubMemberOnly||guide.guideEligible===false)));
    };
    void load();
    const refresh=()=>void load();
    const timer=window.setInterval(refresh,30_000);
    window.addEventListener("focus",refresh);
    window.addEventListener("patikayolcusu-guides-updated",refresh);
    window.addEventListener("patikayolcusu-member-profile-updated",refresh);
    window.addEventListener("storage",refresh);
    return()=>{active=false;window.clearInterval(timer);window.removeEventListener("focus",refresh);window.removeEventListener("patikayolcusu-guides-updated",refresh);window.removeEventListener("patikayolcusu-member-profile-updated",refresh);window.removeEventListener("storage",refresh)};
  },[]);
  return guideOptions;
}
const initialMemberRequests: MemberRequest[] = [];
const participantDetails: Record<string, { phone: string; identity: string }> = {};

function getParticipantPdfDetail(name:string) {
  const fallback=participantDetails[name]||{phone:"—",identity:"—"};
  const normalizedName=name.trim().toLocaleLowerCase("tr-TR");
  try {
    const savedProfile=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"null");
    if(savedProfile&&String(savedProfile.name||"").trim().toLocaleLowerCase("tr-TR")===normalizedName){
      return {
        phone:String(savedProfile.phone||"").trim()||fallback.phone,
        identity:String(savedProfile.identity||"").trim()||fallback.identity,
      };
    }
    const syncedProfile=JSON.parse(appStorage.getItem("patikayolcusu-member-profile-update")||"null");
    if(syncedProfile&&String(syncedProfile.name||"").trim().toLocaleLowerCase("tr-TR")===normalizedName){
      return {
        phone:String(syncedProfile.phone||"").trim()||fallback.phone,
        identity:String(syncedProfile.identity||"").trim()||fallback.identity,
      };
    }
  } catch {/* Kayıt bozuksa mevcut yedek katılımcı bilgisi kullanılır. */}
  return fallback;
}

const hikingClubs: HikingClub[] = [];

function openPdfPage(html: string) {
  const english=appStorage.getItem("patikayolcusu-language")==="en";
  document.getElementById("participant-pdf-viewer")?.remove();
  const viewer=document.createElement("section");
  viewer.id="participant-pdf-viewer";
  viewer.setAttribute("role","dialog");
  viewer.setAttribute("aria-modal","true");
  viewer.setAttribute("aria-label",english?"Participant PDF preview":"Katılımcı PDF önizleme");
  viewer.style.cssText="position:fixed;inset:0;z-index:100000;display:flex;flex-direction:column;background:#eef4f0";
  const toolbar=document.createElement("nav");
  toolbar.style.cssText="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:calc(10px + env(safe-area-inset-top)) 12px 10px;background:#075f3f;color:#fff;box-shadow:0 2px 12px #0003";
  const title=document.createElement("strong");
  title.textContent=english?"Participant list is ready":"Katılımcı listesi hazır";
  title.style.cssText="font:800 14px Arial,sans-serif";
  const actions=document.createElement("div");
  actions.style.cssText="display:flex;gap:8px";
  const printButton=document.createElement("button");
  printButton.type="button";
  printButton.textContent=english?"Save / print PDF":"PDF kaydet / yazdır";
  printButton.style.cssText="border:0;border-radius:9px;padding:10px 12px;background:#d87850;color:#fff;font-weight:800";
  const closeButton=document.createElement("button");
  closeButton.type="button";
  closeButton.textContent=english?"Back":"Geri";
  closeButton.style.cssText="border:0;border-radius:9px;padding:10px 12px;background:#fff;color:#075f3f;font-weight:800";
  const frame=document.createElement("iframe");
  frame.title=english?"Participant PDF":"Katılımcı PDF";
  frame.style.cssText="width:100%;flex:1;border:0;background:#fff";
  const pdfUrl=URL.createObjectURL(new Blob([html],{type:"text/html;charset=utf-8"}));
  frame.src=pdfUrl;
  printButton.addEventListener("click",()=>frame.contentWindow?.print());
  closeButton.addEventListener("click",()=>{URL.revokeObjectURL(pdfUrl);viewer.remove()});
  actions.append(printButton,closeButton);
  toolbar.append(title,actions);
  viewer.append(toolbar,frame);
  document.body.appendChild(viewer);
}

function participantPdfCopy(){
  const english=appStorage.getItem("patikayolcusu-language")==="en";
  return english?{lang:"en",locale:"en-US",title:"Participant List",subtitle:"EVENT PARTICIPANT AND SIGNATURE LIST",event:"Event",date:"Date / Meeting",guides:"Lead guide / Sweep guide",confirmed:"Approved participants",people:"people",name:"Full Name",phone:"Phone",identity:"Identity Number",signature:"Signature",leadSignature:"Lead Guide Signature",sweepSignature:"Sweep Guide Signature",footer:"ConnectTrail · Club Management",created:"Created"}:{lang:"tr",locale:"tr-TR",title:"Katılımcı Listesi",subtitle:"ETKİNLİK KATILIMCI VE İMZA LİSTESİ",event:"Etkinlik",date:"Tarih / Buluşma",guides:"Ana rehber / Artçı",confirmed:"Onaylı katılımcı",people:"kişi",name:"Ad Soyad",phone:"Telefon",identity:"T.C. Kimlik No",signature:"İmza",leadSignature:"Ana Rehber İmzası",sweepSignature:"Artçı İmzası",footer:"ConnectTrail · Kulüp Yönetimi",created:"Oluşturulma"};
}

type AccountUser = NonNullable<SupabaseSession["user"]>;
type AccountSession = { user?: AccountUser };
type AccountSessionState = { ok: true; user?: AccountUser; approvalStatus: "pending" | "approved" | "rejected" | null; phone: { verified: boolean; phone: string | null } };

function sessionErrorFrom(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

async function fetchAccountSessionState(init?: RequestInit): Promise<AccountSessionState> {
  const response = await apiFetch("/api/auth/session", { method: "POST", cache: "no-store", ...init });
  const payload = await response.json().catch(() => ({})) as { user?: AccountUser; approvalStatus?: AccountSessionState["approvalStatus"]; phone?: AccountSessionState["phone"]; error?: unknown };
  if (!response.ok) throw sessionErrorFrom(response.status, typeof payload.error === "string" ? payload.error : "Oturum doğrulanamadı.");
  return { ok: true, user: payload.user, approvalStatus: payload.approvalStatus ?? null, phone: payload.phone ?? { verified: false, phone: null } };
}

async function requestAccountRefresh(): Promise<AccountSessionState> {
  const response = await apiFetch("/api/auth/refresh", { method: "POST" });
  const payload = await response.json().catch(() => ({})) as { user?: AccountUser; approvalStatus?: AccountSessionState["approvalStatus"]; phone?: AccountSessionState["phone"]; error?: unknown };
  if (!response.ok) throw sessionErrorFrom(response.status, typeof payload.error === "string" ? payload.error : "Oturum yenilenemedi.");
  return { ok: true, user: payload.user, approvalStatus: payload.approvalStatus ?? null, phone: payload.phone ?? { verified: false, phone: null } };
}

export default function Home() {
  const clubName=useClubName();
  const clubImage=useClubImage();
  const currentParticipant = currentProfileName();
  const accountPhoto=useAccountPhoto();
  const [role, setRole] = useState<Role | null>(null);
  const [, setAccountType] = useState<Role | null>(null);
  const [accountReady, setAccountReady] = useState(false);
  const [authReady,setAuthReady]=useState(false);
  const [authSession,setAuthSession]=useState<AccountSession|null>(null);
  const [verificationSession,setVerificationSession]=useState<AccountSession|null>(null);
  const [serverSessionReady,setServerSessionReady]=useState(false);
  const [clubManagementAllowed,setClubManagementAllowed]=useState(false);
  const [clubMembershipChecked,setClubMembershipChecked]=useState(false);
  const [clubMembershipVerified,setClubMembershipVerified]=useState(false);
  const [,setServerSessionError]=useState("");
  const [serverSessionRetry,setServerSessionRetry]=useState(0);
  const [authBusy,setAuthBusy]=useState(false);
  const [authError,setAuthError]=useState("");
  const [authNotice,setAuthNotice]=useState("");
  const [recoverySession,setRecoverySession]=useState<SupabaseSession|null>(null);
  const [language,setLanguage]=useState<Language>("tr");
  const [tab, setTab] = useState<Tab>("home");
  const [participantEventToOpen,setParticipantEventToOpen]=useState<ManagedEvent|null>(null);
  const [openWalkRouteCreator,setOpenWalkRouteCreator]=useState(false);
  const [profilePanelRequest,setProfilePanelRequest]=useState<ParticipantProfilePanel|null>(null);
  const [walkActive, setWalkActive] = useState(false);
  const [startDialog, setStartDialog] = useState(false);
  const [startPending,setStartPending]=useState(false);
  const [attendanceCheckOpen,setAttendanceCheckOpen]=useState(false);
  const [absentParticipants,setAbsentParticipants]=useState<string[]>([]);
  const [endDialog, setEndDialog] = useState(false);
  const [saveRouteDialog, setSaveRouteDialog] = useState(false);
  const [endStats,setEndStats]=useState<LiveWalkStats|null>(null);
  const [walkReport,setWalkReport]=useState<WalkReportData|null>(null);
  const [startEvent, setStartEvent] = useState<ManagedEvent | null>(null);
  const [toast, setToast] = useState("");
  const [unreadCount, setUnreadCount] = useState(0);
  const [guideAssignment, setGuideAssignment] = useState<"Ana Rehber" | "Artçı Rehber" | null>(null);
  const [selectedLiveEvent,setSelectedLiveEvent]=useState<ManagedEvent|null>(null);
  const [liveEventNotice,setLiveEventNotice]=useState("");
  const [roleMenuOpen,setRoleMenuOpen]=useState(false);
  const clearExpiredSession=useCallback((message:string)=>{
    clearUserLocalData();
    void apiFetch("/api/auth/session",{method:"DELETE"}).catch(()=>{});
    try{
      appStorage.removeItem(SUPABASE_SESSION_KEY);
      appStorage.removeItem("patikayolcusu-account-type");
      appStorage.removeItem("patikayolcusu-active-view");
    }catch{}
    setAuthSession(null);
    setServerSessionReady(false);
    setServerSessionError("");
    setVerificationSession(null);
    setRecoverySession(null);
    setRole(null);
    setAccountType(null);
    setRoleMenuOpen(false);
    setAuthNotice("");
    setAuthError(message);
  },[]);
  useEffect(()=>{
    if(!authSession?.user?.id){setServerSessionReady(false);setServerSessionError("");return}
    let cancelled=false;let retryTimer:number|undefined;
    const offlineAtStart=typeof navigator!=="undefined"&&navigator.onLine===false;
    if(!offlineAtStart)setServerSessionReady(false);
    setServerSessionError("");
    const handleOnline=()=>{if(!cancelled)setServerSessionRetry(value=>value+1)};
    window.addEventListener("online",handleOnline);
    const establishServerSession=async()=>{
      const controller=new AbortController();
      const timeout=window.setTimeout(()=>controller.abort(),10000);
      try{
        const state=await fetchAccountSessionState({method:"POST",signal:controller.signal});
        if(cancelled)return;
        const next={user:state.user};
        if(!next.user?.id){clearExpiredSession("Oturum doğrulanamadı. Lütfen yeniden giriş yapın.");return}
        appStorage.setItem(SUPABASE_SESSION_KEY,JSON.stringify(next));
        if(state.approvalStatus==="rejected"){clearExpiredSession("Hesabınız yönetici tarafından reddedildi.");return}
        if(state.approvalStatus!=="approved"&&!state.phone.verified){setVerificationSession(next);setAuthSession(null);return}
        setServerSessionReady(true);setServerSessionError("");
      }catch(error){
        if(cancelled)return;
        const status=error&&typeof error==="object"&&"status" in error&&typeof error.status==="number"?error.status:0;
        if(status===401||status===403){clearExpiredSession(status===403&&error instanceof Error&&error.message?error.message:"Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.");return}
        const offline=typeof navigator!=="undefined"&&navigator.onLine===false;
        setServerSessionError(error instanceof Error&&error.message.startsWith("Oturum")?error.message:"Bağlantı zaman aşımına uğradı.");
        if(offline||error instanceof TypeError||(error instanceof Error&&(error.name==="AbortError"||error.name==="TypeError")))setServerSessionReady(true);
        retryTimer=window.setTimeout(()=>{if(!cancelled)setServerSessionRetry(value=>value+1)},offline?15000:20000);
      }finally{window.clearTimeout(timeout)}
    };
    void establishServerSession();
    return()=>{cancelled=true;if(retryTimer!==undefined)window.clearTimeout(retryTimer);window.removeEventListener("online",handleOnline)};
  },[authSession?.user?.id,serverSessionRetry,clearExpiredSession]);
  const syncOnboardingData=async(session:AccountSession,selected:Role)=>{
    const metadata=session.user?.user_metadata||{};
    const fullName=String(metadata.full_name||"").trim();
    const email=String(session.user?.email||"").trim().toLowerCase();
    const metadataGender=normalizeProfileGender(metadata.gender);
    try{
      const raw=appStorage.getItem("patikayolcusu-participant-profile");
      const existing=raw?JSON.parse(raw) as Record<string,unknown>:{};
      const next={...existing};
      if(fullName&&!String(existing.name||"").trim())next.name=fullName;
      if(email&&!String(existing.email||"").trim())next.email=email;
      if(metadataGender&&!normalizeProfileGender(existing.gender))next.gender=metadataGender;
      if(next.name||next.email||next.gender)appStorage.setItem("patikayolcusu-participant-profile",JSON.stringify(next));
    }catch{}
    if(selected!=="club")return;
    const clubName=String(metadata.club_name||"").trim();
    if(!clubName)return;
    try{
      const saved=appStorage.getItem("patikayolcusu-club-profile");
      if(!saved)appStorage.setItem("patikayolcusu-club-profile",JSON.stringify({name:clubName,managerName:fullName,description:"",phone:"",phoneCountryCode:"TR",phoneNational:"",email,country:"",province:"",district:"",instagram:"",facebook:""}));
    }catch{}
    try{
      const response=await apiFetch("/api/clubs",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:clubName,ensureExisting:true})});
      if(response.ok)window.dispatchEvent(new Event("patikayolcusu-club-profile-updated"));
    }catch{}
  };
  const applySessionState=useCallback((state:AccountSessionState,isActive:()=>boolean=()=>true)=>{
    if(state.approvalStatus==="rejected"){if(isActive())clearExpiredSession("Hesabınız yönetici tarafından reddedildi.");return}
    const next={user:state.user};
    if(!next.user?.id){if(isActive())clearExpiredSession("Oturum doğrulanamadı. Lütfen yeniden giriş yapın.");return}
    try{appStorage.setItem(SUPABASE_SESSION_KEY,JSON.stringify(next))}catch{}
    if(state.approvalStatus==="approved"||state.phone.verified){
      if(isActive()){setVerificationSession(null);setAuthSession(next)}
      return;
    }
    if(isActive()){setAuthSession(null);setVerificationSession(next)}
  },[clearExpiredSession]);
  const enterVerifiedAccount=async(session:AccountSession,notice?:string)=>{
    const onboardingResponse=await apiFetch("/api/auth/onboarding",{method:"POST"});
    const onboarding=await onboardingResponse.json().catch(()=>({})) as {accountType?:Role;user?:AccountUser;error?:string};
    if(!onboardingResponse.ok)throw new Error(onboarding.error||"Hesap kurulumu tamamlanamadı");
    const selected:Role=onboarding.accountType==="club"?"club":"participant";
    const next={user:onboarding.user||session.user};
    try{appStorage.setItem(SUPABASE_SESSION_KEY,JSON.stringify(next))}catch{}
    await syncOnboardingData(next,selected);
    appStorage.setItem("patikayolcusu-account-type",selected);
    appStorage.setItem("patikayolcusu-active-view",selected);
    setVerificationSession(null);
    setAuthSession(next);
    setAccountType(selected);
    setRole(selected);
    setTab("home");
    setAuthNotice(notice||(selected==="club"?"Telefon doğrulandı · Kulübünüz ve ana yönetici hesabınız oluşturuldu.":"Telefon doğrulandı · Katılımcı hesabınız hazır."));
    void requestConnectTrailMobilePermissions();
  };
  useEffect(()=>{setRoleMenuOpen(false)},[role,tab]);

  useEffect(()=>{
    if(!authSession?.user?.id||!serverSessionReady){setClubManagementAllowed(false);setClubMembershipChecked(false);setClubMembershipVerified(false);return}
    let cancelled=false;
    setClubMembershipChecked(false);
    setClubMembershipVerified(false);
    apiFetch('/api/clubs',{cache:'no-store'}).then(async response=>{
      if(!response.ok){
        if(response.status===401||response.status===403){if(!cancelled){setClubManagementAllowed(false);setClubMembershipVerified(true);setClubMembershipChecked(true)}return}
        throw new Error('Kulüp üyelikleri doğrulanamadı');
      }
      const body=await response.json() as {clubs?:Array<{role?:string;status?:string}>};
      const allowed=Array.isArray(body.clubs)&&body.clubs.some(club=>club.status==='active'&&(club.role==='owner'||club.role==='assistant'));
      if(!cancelled){setClubManagementAllowed(allowed);setClubMembershipVerified(true);setClubMembershipChecked(true)}
    }).catch(()=>{if(!cancelled)setClubMembershipChecked(true)});
    return()=>{cancelled=true};
  },[authSession?.user?.id,serverSessionReady]);

  useEffect(()=>{
    if(!clubMembershipChecked||!clubMembershipVerified||clubManagementAllowed||role!=='club')return;
    setRole('participant');
    setTab('home');
    setRoleMenuOpen(false);
    try{appStorage.setItem('patikayolcusu-active-view','participant')}catch{/* Görünüm oturum boyunca korunur. */}
  },[clubMembershipChecked,clubMembershipVerified,clubManagementAllowed,role]);

  useEffect(()=>{
    let active=true;
    const restore=async()=>{
      try{
        const recovery=supabaseRecoverySessionFromUrl(window.location.href);
        if(recovery){
          const linkType=new URL(window.location.href).hash.match(/(?:^|&)type=([^&]+)/)?.[1];
          window.history.replaceState({},document.title,window.location.pathname+window.location.search);
          if(linkType==="recovery"){if(active){setRecoverySession(recovery);setAuthReady(true)};return}
          const exchanged=await apiFetch("/api/auth/session",{method:"POST",headers:{authorization:`Bearer ${recovery.access_token}`},body:JSON.stringify({refresh_token:recovery.refresh_token||""})});
          if(exchanged.ok){const state=await exchanged.json() as AccountSessionState;if(active)applySessionState(state);}
          else if(active)setAuthError("Oturum doğrulanamadı. Lütfen yeniden giriş yapın.");
          return;
        }
        let saved:(AccountSession&{access_token?:string;refresh_token?:string})|null=null;
        try{const raw=appStorage.getItem(SUPABASE_SESSION_KEY);saved=raw?JSON.parse(raw) as AccountSession&{access_token?:string;refresh_token?:string}:null}catch{}
        if(typeof navigator!=="undefined"&&navigator.onLine===false){
          if(!active)return;
          if(saved?.user){setAuthSession({user:saved.user});setAuthError("Çevrimdışı mod · Kayıtlı oturumla açıldı.");}
          return;
        }
        let state:AccountSessionState|null=null;
        if(saved?.access_token){
          // One-time migration: exchange legacy localStorage tokens for HttpOnly cookies, then scrub them.
          const migrated=await apiFetch("/api/auth/session",{method:"POST",headers:{authorization:`Bearer ${saved.access_token}`},body:JSON.stringify({refresh_token:saved.refresh_token||""})});
          if(migrated.ok)state=await migrated.json() as AccountSessionState;
          else{try{appStorage.removeItem(SUPABASE_SESSION_KEY)}catch{}}
        }
        if(!state){
          const response=await apiFetch("/api/auth/session",{method:"POST",cache:"no-store"});
          if(!response.ok){
            if(response.status===401||response.status===403){
              if(saved?.user)clearExpiredSession("Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.");
              return;
            }
            throw sessionErrorFrom(response.status,"Oturum sunucusuna ulaşılamadı.");
          }
          state=await response.json() as AccountSessionState;
        }
        if(active)applySessionState(state);
      }catch(error){
        if(!active)return;
        const status=error&&typeof error==="object"&&"status" in error&&typeof error.status==="number"?error.status:0;
        if(status===401||status===403){clearExpiredSession("Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.");return}
        try{const saved=JSON.parse(appStorage.getItem(SUPABASE_SESSION_KEY)||"null") as AccountSession|null;if(saved?.user)setAuthSession(saved)}catch{}
        try{if(appStorage.getItem(SUPABASE_SESSION_KEY))setAuthError("Oturum kontrolü tamamlanamadı. Bağlantı kurulunca yeniden denenecek.")}catch{}
      }
      finally{if(active)setAuthReady(true)}
    };
    void restore();
    return()=>{active=false};
  },[applySessionState,clearExpiredSession]);

  const completeLogin=async(emailLabel:string)=>{
    const state=await fetchAccountSessionState();
    if(state.approvalStatus==="rejected"){void apiFetch("/api/auth/session",{method:"DELETE"});throw new Error("Hesabınız yönetici tarafından reddedildi.");}
    const next={user:state.user};
    if(state.approvalStatus!=="approved"&&!state.phone.verified){
      try{appStorage.setItem(SUPABASE_SESSION_KEY,JSON.stringify(next))}catch{}
      setVerificationSession(next);
      setAuthNotice("");
      return;
    }
    await enterVerifiedAccount(next,`Giriş başarılı · ${emailLabel}`);
  };

  const loginWithPhone=async(phoneInput:string,password:string)=>{
    setAuthBusy(true);setAuthError("");setAuthNotice("");
    try{
      const normalizedPhone=normalizeInternationalMobile(phoneInput)||phoneInput.trim();
      const response=await fetch("/api/auth/phone/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone:normalizedPhone,password})});
      const data=await response.json().catch(()=>({})) as {error?:string};
      if(!response.ok)throw new Error(data.error||"Telefon numarası veya şifre hatalı.");
      await completeLogin(normalizedPhone);
    }catch(error){setAuthError(error instanceof Error?error.message:"Giriş yapılamadı")}
    finally{setAuthBusy(false)}
  };

  const sendSignupCode=async(phoneInput:string)=>{
    setAuthBusy(true);setAuthError("");setAuthNotice("");
    try{
      const response=await fetch("/api/auth/phone/register/send",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone:phoneInput})});
      const data=await response.json().catch(()=>({})) as {error?:string;phone?:string};
      if(!response.ok)throw new Error(data.error||"Doğrulama kodu gönderilemedi.");
      setAuthNotice(`Doğrulama kodu ${data.phone||phoneInput} numarasına gönderildi.`);
      return true;
    }catch(error){setAuthError(error instanceof Error?error.message:"Doğrulama kodu gönderilemedi.");return false}
    finally{setAuthBusy(false)}
  };

  const signUp=async(input:PhoneSignupInput,code:string)=>{
    setAuthBusy(true);setAuthError("");setAuthNotice("");
    try{
      const response=await fetch("/api/auth/phone/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...input,code})});
      const data=await response.json().catch(()=>({})) as {error?:string};
      if(!response.ok)throw new Error(data.error||"Hesap oluşturulamadı");
      await enterVerifiedAccount({});
    }
    catch(error){setAuthError(error instanceof Error?error.message:"Hesap oluşturulamadı")}
    finally{setAuthBusy(false)}
  };

  const sendPhoneLoginCode=async(phone:string)=>{
    setAuthBusy(true);setAuthError("");setAuthNotice("");
    try{
      const response=await fetch("/api/auth/phone-login/send",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone})});
      const data=await response.json().catch(()=>({})) as {error?:string;phone?:string};
      if(!response.ok)throw new Error(data.error||"Doğrulama kodu gönderilemedi.");
      setAuthNotice(`Doğrulama kodu ${data.phone||phone} numarasına gönderildi.`);
      return true;
    }catch(error){setAuthError(error instanceof Error?error.message:"Doğrulama kodu gönderilemedi.");return false}
    finally{setAuthBusy(false)}
  };

  const loginWithPhoneCode=async(phone:string,code:string)=>{
    setAuthBusy(true);setAuthError("");setAuthNotice("");
    try{
      const response=await fetch("/api/auth/phone-login/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone,code})});
      const data=await response.json().catch(()=>({})) as {error?:string};
      if(!response.ok)throw new Error(data.error||"Kod doğrulanamadı.");
      await completeLogin(phone);
    }catch(error){setAuthError(error instanceof Error?error.message:"Giriş yapılamadı")}
    finally{setAuthBusy(false)}
  };

  const updateRecoveredPassword=async(password:string)=>{
    if(!recoverySession?.access_token)return;
    setAuthBusy(true);setAuthError("");
    try{
      const response=await apiFetch("/api/auth/password",{method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${recoverySession.access_token}`},body:JSON.stringify({password})});
      const data=await response.json().catch(()=>({})) as {error?:string};
      if(!response.ok)throw new Error(data.error||"Şifre değiştirilemedi");
      const established=await apiFetch("/api/auth/session",{method:"POST",headers:{authorization:`Bearer ${recoverySession.access_token}`},body:JSON.stringify({refresh_token:recoverySession.refresh_token||""})});
      setRecoverySession(null);
      if(established.ok){const state=await established.json() as AccountSessionState;applySessionState(state);setAuthNotice("Şifreniz başarıyla değiştirildi · Oturumunuz açıldı.");}
      else setAuthNotice("Şifreniz başarıyla değiştirildi. Lütfen yeni şifrenizle giriş yapın.");
    }catch(error){setAuthError(error instanceof Error?error.message:"Şifre değiştirilemedi")}
    finally{setAuthBusy(false)}
  };

  const changeSignedInPassword=async(newPassword:string)=>{
    if(!authSession?.user)throw new Error("Oturumunuz sona ermiş. Lütfen yeniden giriş yapın.");
    const response=await apiFetch("/api/auth/password",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({password:newPassword})});
    const data=await response.json().catch(()=>({})) as {error?:string};
    if(!response.ok)throw new Error(data.error||"Şifre değiştirilemedi.");
    setAuthNotice("Şifreniz başarıyla değiştirildi.");
  };

  const signOut=()=>{
    clearUserLocalData(authSession?.user?.id);
    void apiFetch("/api/auth/session",{method:"DELETE"});
    try{
      appStorage.removeItem(SUPABASE_SESSION_KEY);
      appStorage.removeItem("patikayolcusu-account-type");
      appStorage.removeItem("patikayolcusu-active-view");
    }catch{}
    setAuthSession(null);setRole(null);setAccountType(null);setRoleMenuOpen(false);setAuthNotice("");setAuthError("");
    window.location.reload();
  };

  useEffect(()=>{
    if(!authNotice)return;
    const timer=window.setTimeout(()=>setAuthNotice(""),4500);
    return()=>window.clearTimeout(timer);
  },[authNotice]);

  useEffect(()=>{
    if(!authSession?.user?.id)return;
    let stopped=false,refreshing=false;
    let timer:number|undefined;
    const schedule=(ms:number)=>{if(stopped)return;if(timer)window.clearTimeout(timer);timer=window.setTimeout(()=>{void refresh()},ms)};
    const refresh=async()=>{
      if(stopped||refreshing)return;
      refreshing=true;
      try{
        const state=await requestAccountRefresh();
        if(stopped)return;
        const next={user:state.user};
        appStorage.setItem(SUPABASE_SESSION_KEY,JSON.stringify(next));
        setAuthSession(next);
        setAuthError("");
        schedule(45*60_000);
      }catch(error){
        if(stopped)return;
        const status=error&&typeof error==="object"&&"status" in error&&typeof error.status==="number"?error.status:0;
        if(status===400||status===401||status===403){stopped=true;clearExpiredSession("Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.");return}
        setAuthError("Oturum bağlantısı yenileniyor. Yürüyüş kaydı cihazda devam ediyor.");schedule(15000);
      }finally{refreshing=false}
    };
    schedule(45*60_000);
    const onVisible=()=>{if(document.visibilityState==="visible"&&!refreshing){if(timer)window.clearTimeout(timer);void refresh()}};
    document.addEventListener("visibilitychange",onVisible);
    return()=>{stopped=true;if(timer)window.clearTimeout(timer);document.removeEventListener("visibilitychange",onVisible)};
  },[authSession?.user?.id,clearExpiredSession]);

  useEffect(()=>{void registerOfflineMapServiceWorker()},[]);

  useEffect(() => {
    try {
      if(recoverStaleLiveState(appStorage,currentLocalDate()))void stopConnectTrailBackgroundTracking();
      const savedLanguage=appStorage.getItem("patikayolcusu-language");
      if(savedLanguage==="tr"||savedLanguage==="en")setLanguage(savedLanguage);
      const savedAccount = appStorage.getItem("patikayolcusu-account-type") as Role | null;
      const savedView = appStorage.getItem("patikayolcusu-active-view") as Role | null;
      const cameraReturnAt=Number(appStorage.getItem("patikayolcusu-live-camera-return-at"));
      const returnToLive=shouldResumeLiveScreen(appStorage,currentLocalDate())||(cameraReturnAt>0&&Date.now()-cameraReturnAt<15*60*1000&&Boolean(appStorage.getItem("patikayolcusu-selected-live-event-id")));
      if (savedAccount === "participant" || savedAccount === "club") {
        setAccountType(savedAccount);
        setRole(savedAccount === "club" && savedView === "participant" ? "participant" : savedAccount);
        setTab(returnToLive?"live":"home");
      }
    } catch { /* İlk kurulum ekranı gösterilir. */ }
    setAccountReady(true);
  }, []);

  useEffect(()=>{
    if(!authReady||!accountReady||!authSession)return;
    try{if(tab==="live")appStorage.setItem(LIVE_SCREEN_OPEN_KEY,"true");else appStorage.removeItem(LIVE_SCREEN_OPEN_KEY)}catch{}
  },[tab,authReady,accountReady,authSession]);

  useEffect(()=>{const refreshActiveWalk=()=>{try{const activeId=Number(appStorage.getItem("patikayolcusu-active-event-id"));const isActive=appStorage.getItem("patikayolcusu-walk-active")==="true";const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");setWalkActive(Boolean(isActive&&events.some(event=>event.id===activeId&&event.published&&!event.cancelledAt&&!event.completedAt&&!eventDateHasPassed(event.rawDate))))}catch{setWalkActive(false)}};refreshActiveWalk();window.addEventListener("patikayolcusu-walk-state-updated",refreshActiveWalk);window.addEventListener("storage",refreshActiveWalk);return()=>{window.removeEventListener("patikayolcusu-walk-state-updated",refreshActiveWalk);window.removeEventListener("storage",refreshActiveWalk)}},[]);

  const changeLanguage=(next:Language)=>{setLanguage(next);try{appStorage.setItem("patikayolcusu-language",next)}catch{/* Dil seçimi bu oturumda korunur. */}};

  const refreshUnread = useCallback(() => {
    try {
      const announcements: Announcement[] = JSON.parse(appStorage.getItem("patikayolcusu-announcements") || "[]");
      const readIds: Array<string | number> = JSON.parse(appStorage.getItem("patikayolcusu-read-announcements") || "[]");
      const invitations: ClubInvitation[] = JSON.parse(appStorage.getItem("patikayolcusu-club-invitations") || "[]");
      setUnreadCount(announcements.filter(item => (!item.recipientName || item.recipientName === currentParticipant) && !readIds.includes(item.id)).length + invitations.filter(item=>item.status==="pending").length);
    } catch { setUnreadCount(0); }
  }, [currentParticipant]);

  useEffect(() => {
    refreshUnread();
    const refresh = () => refreshUnread();
    window.addEventListener("patikayolcusu-announcements-updated", refresh);
    window.addEventListener("patikayolcusu-invitations-updated", refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("patikayolcusu-announcements-updated", refresh); window.removeEventListener("patikayolcusu-invitations-updated", refresh); window.removeEventListener("storage", refresh); };
  }, [role, refreshUnread]);

  useEffect(() => {
    if (!authSession?.user?.id) return;
    let active = true;
    const syncNotifications = async () => {
      try {
        const response = await apiFetch("/api/club-data", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json() as { announcements?: Announcement[]; reviews?: ClubReview[]; myReviewedEvents?: string[]; adminNotifications?: Array<{ id?: string | number; kind?: string; name?: string; message?: string; clubs?: string[]; updatedAt?: string }> };
        if (!active) return;
        if (Array.isArray(data.announcements)) {
          let local: Announcement[] = [];
          try { local = JSON.parse(appStorage.getItem("patikayolcusu-announcements") || "[]"); } catch {}
          const merged = mergeAnnouncements(Array.isArray(local) ? local : [], data.announcements);
          if (JSON.stringify(merged) !== JSON.stringify(local)) {
            appStorage.setItem("patikayolcusu-announcements", JSON.stringify(merged));
            window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
          }
        }
        if (Array.isArray(data.adminNotifications) && data.adminNotifications.length) {
          type AdminNotice = { id?: string | number; kind?: string; name?: string; message?: string; clubs?: string[]; updatedAt?: string };
          let localNotices: AdminNotice[] = [];
          try { const parsed = JSON.parse(appStorage.getItem("patikayolcusu-club-admin-notifications") || "[]"); if (Array.isArray(parsed)) localNotices = parsed.filter((item): item is AdminNotice => Boolean(item) && typeof item === "object"); } catch {}
          const noticeMap = new Map<string, AdminNotice>();
          [...data.adminNotifications, ...localNotices].forEach(item => { if (item && typeof item === "object") noticeMap.set(String(item.id ?? JSON.stringify(item)), item); });
          const mergedNotices = [...noticeMap.values()].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
          if (JSON.stringify(mergedNotices) !== JSON.stringify(localNotices)) {
            appStorage.setItem("patikayolcusu-club-admin-notifications", JSON.stringify(mergedNotices));
            window.dispatchEvent(new Event("patikayolcusu-club-admin-notifications-updated"));
          }
        }
        if (Array.isArray(data.reviews) || Array.isArray(data.myReviewedEvents)) {
          let localReviews: ClubReview[] = [];
          try { localReviews = JSON.parse(appStorage.getItem("patikayolcusu-club-reviews") || "[]"); } catch {}
          if (!Array.isArray(localReviews)) localReviews = [];
          const { migrated, cleanedLocal } = await migrateLocalClubReviews(localReviews, Array.isArray(data.myReviewedEvents) ? data.myReviewedEvents : []);
          if (!active) return;
          const serverEventSet = new Set(Array.isArray(data.myReviewedEvents) ? data.myReviewedEvents : []);
          const pendingLocalReviews = cleanedLocal.filter(item => item && typeof item.event === "string" && appStorage.getItem(`patikayolcusu-reviewed:${item.event}`) === "1" && !serverEventSet.has(item.event));
          const mergedReviews = mergeClubReviews([...migrated, ...pendingLocalReviews], Array.isArray(data.reviews) ? data.reviews : []);
          if (migrated.length || JSON.stringify(mergedReviews) !== JSON.stringify(localReviews)) {
            appStorage.setItem("patikayolcusu-club-reviews", JSON.stringify(mergedReviews));
            window.dispatchEvent(new Event("patikayolcusu-reviews-updated"));
          }
        }
      } catch { /* Bildirimler bağlantı gelince yeniden eşitlenir. */ }
    };
    void syncNotifications();
    const onVisible = () => { if (document.visibilityState === "visible") void syncNotifications(); };
    window.addEventListener("focus", syncNotifications);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void syncNotifications(); }, 30_000);
    return () => {
      active = false;
      window.removeEventListener("focus", syncNotifications);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [authSession?.user?.id]);

  useEffect(() => {
    if (!authSession?.user?.id) return;
    let active = true;
    const syncRoutePhotos = async () => {
      try {
        const localPhotos = readRoutePhotoCache();
        const uploaded: RoutePhoto[] = [];
        const replacedIds = new Set<string>();
        for (const photo of localPhotos) {
          if (typeof photo.dataUrl !== "string" || !photo.dataUrl.startsWith("data:")) continue;
          const result = await uploadRoutePhotoToServer(photo);
          if (result) { uploaded.push(result); replacedIds.add(photo.id); }
        }
        const response = await apiFetch("/api/route-photos", { cache: "no-store" });
        let remotePhotos: RoutePhoto[] = [];
        let remoteLoaded = false;
        if (response.ok) {
          const data = await response.json() as { photos?: RoutePhoto[] };
          if (Array.isArray(data.photos)) { remotePhotos = data.photos.filter((item): item is RoutePhoto => Boolean(item) && typeof item === "object" && typeof item.id === "string"); remoteLoaded = true; }
        }
        if (!active) return;
        const latest = readRoutePhotoCache();
        const pendingLocal = latest.filter(item => !replacedIds.has(item.id) && typeof item.dataUrl === "string" && item.dataUrl.startsWith("data:"));
        let merged: RoutePhoto[];
        if (remoteLoaded) {
          const synced = new Map<string, RoutePhoto>();
          [...remotePhotos, ...uploaded].forEach(photo => { if (photo && typeof photo.id === "string") synced.set(photo.id, photo); });
          pendingLocal.forEach(photo => synced.set(photo.id, photo));
          merged = [...synced.values()];
        } else {
          merged = mergeRoutePhotoLists(latest.filter(item => !replacedIds.has(item.id)), uploaded);
        }
        if (JSON.stringify(merged) !== JSON.stringify(latest)) writeRoutePhotoCache(merged);
      } catch {/* Rota fotoğrafları bağlantı gelince eşitlenir. */}
    };
    void syncRoutePhotos();
    const refresh = () => { if (document.visibilityState === "visible") void syncRoutePhotos(); };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => { active = false; window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [authSession?.user?.id]);

  useEffect(() => {
    if (!authSession?.user?.id) return;
    let active = true;
    const syncPreferences = async () => {
      try {
        const response = await apiFetch("/api/user-preferences", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json() as { preferences?: CentralUserPreferences };
        if (!active) return;
        const remote = data.preferences || {};
        const keys: Array<keyof CentralUserPreferences> = ["participantAlerts", "consents", "readAnnouncements", "dismissedHistoryRoutes"];
        const patch: CentralUserPreferences = {};
        const pendingKeys = new Set(readPendingPreferenceKeys());
        let localChanged = false;
        for (const key of keys) {
          const local = readUserPreference(key);
          if (pendingKeys.has(key) && local !== undefined) {
            (patch as Record<string, unknown>)[key] = local;
            continue;
          }
          let value = remote[key];
          if (value === undefined) {
            if (local !== undefined) (patch as Record<string, unknown>)[key] = local;
            continue;
          }
          if ((key === "readAnnouncements" || key === "dismissedHistoryRoutes") && Array.isArray(local) && Array.isArray(value)) {
            const merged = [...new Set([...(local as Array<string | number>), ...(value as Array<string | number>)])];
            if (merged.length !== value.length) (patch as Record<string, unknown>)[key] = merged;
            value = merged as never;
          }
          if (JSON.stringify(local) !== JSON.stringify(value)) {
            try { appStorage.setItem(USER_PREF_STORAGE[key], JSON.stringify(value)); } catch {/* Yerel önbellek yazılamadı. */}
            localChanged = true;
          }
        }
        if (Object.keys(patch).length) await pushUserPreferences(patch);
        if (!active) return;
        if (localChanged) {
          window.dispatchEvent(new Event("connecttrail-user-preferences-updated"));
          window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
        }
      } catch {/* Tercihler bağlantı gelince yeniden eşitlenir. */}
    };
    void syncPreferences();
    const refresh = () => { if (document.visibilityState === "visible") void syncPreferences(); };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => { active = false; window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [authSession?.user?.id]);

  const notify = (message: string) => {
    setToast(language === "en" ? translateUiMessage(message) : message);
    setTimeout(() => setToast(""), 2600);
  };

  useEffect(()=>{
    if(!authSession?.user?.id)return;
    let cancelled=false;
    const flushPending=async()=>{
      if(typeof navigator!=="undefined"&&navigator.onLine===false)return;
      const result=await flushQueuedRouteWrites().catch(()=>({synced:0,remaining:0}));
      if(cancelled||result.synced<1)return;
      window.dispatchEvent(new Event("connecttrail-personal-routes-updated"));
      window.dispatchEvent(new Event("patikayolcusu-walk-reports-updated"));
      window.dispatchEvent(new Event("patikayolcusu-events-updated"));
    };
    const handleOnline=()=>{
      void (async()=>{
        await flushPending();
        try{
          await syncLegacyRouteArchive(currentProfileName()||"Katılımcı");
          if(!cancelled){
            window.dispatchEvent(new Event("connecttrail-personal-routes-updated"));
            window.dispatchEvent(new Event("patikayolcusu-walk-reports-updated"));
          }
        }catch{}
      })();
    };
    void flushPending();
    window.addEventListener("online",handleOnline);
    return ()=>{cancelled=true;window.removeEventListener("online",handleOnline)};
  },[authSession?.user?.id]);

  const rememberActiveEvent = (event: ManagedEvent) => {
    try {
      const startedAt=Date.now();
      const participantCount=approvedEventParticipants(event).length;
      appStorage.setItem("patikayolcusu-active-event-id", String(event.id));
      appStorage.setItem("patikayolcusu-walk-active","true");
      appStorage.setItem("patikayolcusu-route-started-at",String(startedAt));
      appStorage.setItem(liveWalkStatsKey,JSON.stringify({eventId:event.id,eventName:event.name,startedAt,lastSampleAt:startedAt,updatedAt:startedAt,points:[],distanceKm:0,durationSeconds:0,movingDurationSeconds:0,elevationProfile:[],elevationGainM:0,minElevationM:0,maxElevationM:0,averageSpeedKmh:0,maxSpeedKmh:0,stepCount:0,participantCount} satisfies LiveWalkStats));
      appStorage.setItem(liveGeneratedRouteKey,JSON.stringify({eventId:event.id,points:[]}));
      window.dispatchEvent(new Event("patikayolcusu-walk-state-updated"));
    } catch { /* Etkinlik seçimi saklanamazsa başlatma işlemi yine bellekte sürer. */ }
  };

  const requestRouteStart = async () => {
    try {
      const events: ManagedEvent[] = JSON.parse(appStorage.getItem("patikayolcusu-events") || "[]");
      const selectedId = Number(appStorage.getItem("patikayolcusu-selected-live-event-id"));
      const today = new Date();
      const todayKey = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
      const signedInGuide = role === "club" ? currentProfileName() : currentParticipant;
      const selected=events.find(event=>event.id===selectedId&&event.published&&!event.cancelledAt&&!event.completedAt);
      const todays=events.filter(event=>event.rawDate===todayKey&&event.published&&!event.cancelledAt&&!event.completedAt).sort((a,b)=>(a.time||"").localeCompare(b.time||""));
      const signedInUserId=authSession?.user?.id;
      const selectedEvent=(selected?.rawDate===todayKey?selected:null)||todays.find(event=>isAssignedLeadGuide(event,signedInGuide,signedInUserId))||todays[0];
      if (!selectedEvent) { notify("Önce Etkinlikler bölümünden bugünkü etkinliği açıp seçin"); return; }
      appStorage.setItem("patikayolcusu-selected-live-event-id",String(selectedEvent.id));
      if (!isAssignedLeadGuide(selectedEvent,signedInGuide,signedInUserId)) { notify(`Rotayı yalnızca atanmış ana rehber ${selectedEvent.leadGuide} başlatabilir`); return; }
      let eventForCheck=selectedEvent;
      try{
        const response=await apiFetch("/api/events?scope=manager",{headers:clubAuthHeaders(),cache:"no-store"});
        if(response.ok){
          const rows=await response.json() as Array<{eventId:number;userId?:string;name:string;status:Attendance;approved?:boolean|number}>;
          if(Array.isArray(rows)){
            const serverResponses=rows.filter(row=>Number(row.eventId)===selectedEvent.id).map(row=>({userId:row.userId,name:row.name,status:row.status,approved:Boolean(row.approved)}));
            eventForCheck={...selectedEvent,responses:serverResponses};
            const latest:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
            appStorage.setItem("patikayolcusu-events",JSON.stringify(latest.map(event=>event.id===selectedEvent.id?eventForCheck:event)));
            window.dispatchEvent(new Event("patikayolcusu-events-updated"));
          }
        }
      }catch{/* Katılımcı listesi yerel kopyadan açılmaya devam eder. */}
      setStartEvent(eventForCheck);
      setAbsentParticipants([]);
      setAttendanceCheckOpen(true);
    } catch { notify("Etkinlik bilgisi kontrol edilemedi · Lütfen etkinliği yeniden seçin"); }
  };

  const openEventLiveMap = (eventId:number,preview?:ParticipantEvent) => {
    if(!Number.isSafeInteger(eventId)||eventId===0){notify("Etkinlik seçilemedi · Tekrar deneyin");return}
    let events:ManagedEvent[]=[];
    try{const stored=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");if(Array.isArray(stored))events=stored}catch{}
    const local=events.find(item=>item.id===eventId&&item.published&&!item.cancelledAt&&!item.completedAt);
    const cached=selectedLiveEvent?.id===eventId?selectedLiveEvent:null;
    const fallback:ManagedEvent|null=preview?{id:preview.id,name:preview.title,date:preview.date,rawDate:preview.rawDate,time:preview.startTime,point:preview.point,capacity:preview.capacity,route:preview.title,routePoints:preview.routePoints||[],routeDistanceKm:preview.routeDistanceKm,routeType:preview.routeType,durationMinutes:preview.durationMinutes,leadGuide:preview.staffRole==="Ana Rehber"?currentProfileName():"",sweepGuide:preview.staffRole==="Artçı Rehber"?currentProfileName():"",published:true,responses:[],photos:preview.photos,coverPhotoId:preview.coverPhotoId}:null;
    const selectEvent=(selected:ManagedEvent)=>{
      const normalized={...selected,routePoints:safeRoutePoints(selected.routePoints),responses:Array.isArray(selected.responses)?selected.responses:[]};
      const participant=currentProfileName();
      setSelectedLiveEvent(normalized);
      setGuideAssignment(eventStaffRole(normalized,participant,authSession?.user?.id));
      try{if(!local){appStorage.setItem("patikayolcusu-events",JSON.stringify([normalized,...events.filter(item=>item.id!==normalized.id)]));window.dispatchEvent(new Event("patikayolcusu-events-updated"))}}catch{/* Harita bellek sınırına rağmen açılır. */}
    };
    try{appStorage.removeItem("connecttrail-solo-walk");appStorage.setItem("patikayolcusu-selected-live-event-id",String(eventId))}catch{}
    try{appStorage.removeItem(LIVE_SCREEN_DISMISSED_EVENT_KEY)}catch{}
    setLiveEventNotice("");
    if(local||fallback||cached)selectEvent(local||fallback||cached!);
    else{setSelectedLiveEvent(null);setGuideAssignment(null)}
    setTab("live");
    if(!local){
      void apiFetch("/api/events",{cache:"no-store"}).then(async response=>{
        if(!response.ok)throw new Error("Etkinlik servisine ulaşılamadı");
        const remote=await response.json() as ManagedEvent[];
        const published=Array.isArray(remote)?remote.find(item=>item.id===eventId&&item.published&&!item.cancelledAt&&!item.completedAt):null;
        if(!published)throw new Error("Etkinlik kaydı bulunamadı");
        selectEvent(published);setLiveEventNotice("");
      }).catch(error=>setLiveEventNotice(`${error instanceof Error?error.message:"Etkinlik yenilenemedi"} · Tekrar deneyin`));
    }
  };
  const openEventLiveMapRef=useRef(openEventLiveMap);
  openEventLiveMapRef.current=openEventLiveMap;

  useEffect(()=>{
    if(role!=="participant"||!accountReady||!serverSessionReady||tab==="live")return;
    let stopped=false;
    let checking=false;
    const checkForStartedWalk=async()=>{
      if(stopped||checking||document.visibilityState==="hidden")return;
      checking=true;
      try{
        const [eventsResponse,attendanceResponse]=await Promise.all([
          apiFetch("/api/events",{cache:"no-store"}),
          apiFetch("/api/events?scope=mine",{cache:"no-store"})
        ]);
        if(!eventsResponse.ok||!attendanceResponse.ok)return;
        const [events,attendance]=await Promise.all([eventsResponse.json(),attendanceResponse.json()]) as [ManagedEvent[],Array<{eventId:number;status:Attendance;approved?:number|boolean}>];
        if(stopped||!Array.isArray(events)||!Array.isArray(attendance))return;
        const activeEvent=findParticipantLiveEvent(events,attendance,currentParticipant,authSession?.user?.id);
        if(!activeEvent)return;
        if(appStorage.getItem(LIVE_SCREEN_DISMISSED_EVENT_KEY)===String(activeEvent.id))return;
        appStorage.removeItem(LIVE_SCREEN_DISMISSED_EVENT_KEY);
        const own=attendance.find(row=>Number(row.eventId)===activeEvent.id);
        const local:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
        const merged={...activeEvent,responses:[{name:currentParticipant,status:own?.status||"joining",approved:Boolean(own?.approved)}]};
        appStorage.setItem("patikayolcusu-events",JSON.stringify([merged,...local.filter(event=>event.id!==merged.id)]));
        window.dispatchEvent(new Event("patikayolcusu-events-updated"));
        openEventLiveMapRef.current(activeEvent.id);
      }catch{/* Bağlantı yeniden kurulunca sonraki kontrolde etkinlik aranır. */}
      finally{checking=false}
    };
    void checkForStartedWalk();
    const timer=window.setInterval(()=>void checkForStartedWalk(),15_000);
    const onVisible=()=>{if(document.visibilityState==="visible")void checkForStartedWalk()};
    document.addEventListener("visibilitychange",onVisible);
    window.addEventListener("pageshow",onVisible);
    return()=>{stopped=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",onVisible);window.removeEventListener("pageshow",onVisible)};
  },[role,accountReady,serverSessionReady,tab,currentParticipant,authSession?.user?.id]);

  useEffect(()=>{
    if(!accountReady||tab!=="live")return;
    const applyAssignment=(event:ManagedEvent)=>{
      const solo=event.point==="Kişisel rota"||event.id<=-1_000_000_000;
      setGuideAssignment(solo?null:eventStaffRole(event,currentParticipant,authSession?.user?.id));
    };
    if(selectedLiveEvent){applyAssignment(selectedLiveEvent);return}
    const eventId=Number(appStorage.getItem("patikayolcusu-active-event-id")||appStorage.getItem("patikayolcusu-selected-live-event-id"));
    if(!Number.isSafeInteger(eventId)||eventId===0)return;
    try{
      const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
      const event=events.find(item=>item.id===eventId&&item.published&&!item.cancelledAt&&!item.completedAt);
      if(!event)return;
      const normalized={...event,routePoints:safeRoutePoints(event.routePoints),responses:Array.isArray(event.responses)?event.responses:[]};
      setSelectedLiveEvent(normalized);
      applyAssignment(normalized);
    }catch{}
  },[accountReady,tab,selectedLiveEvent?.id,selectedLiveEvent?.leadGuide,selectedLiveEvent?.leadGuideUserId,selectedLiveEvent?.sweepGuide,selectedLiveEvent?.sweepGuideUserId,selectedLiveEvent?.point,currentParticipant,authSession?.user?.id]);

  useEffect(()=>{
    if(!accountReady||tab!=="live"||!role)return;
    const cameraReturnAt=Number(appStorage.getItem("patikayolcusu-live-camera-return-at"));
    if(!(cameraReturnAt>0&&Date.now()-cameraReturnAt<15*60*1000))return;
    const eventId=Number(appStorage.getItem("patikayolcusu-selected-live-event-id"));
    if(Number.isSafeInteger(eventId)&&eventId!==0){
      try{const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");if(!events.some(event=>event.id===eventId))openEventLiveMapRef.current(eventId)}catch{openEventLiveMapRef.current(eventId)}
    }
    appStorage.removeItem("patikayolcusu-live-camera-return-at");
  },[accountReady,role,tab]);

  const beginSoloHistoryRoute = () => {
    try {
      if(appStorage.getItem("connecttrail-solo-walk")!=="true")return;
      setAttendanceCheckOpen(false);
      setStartDialog(false);
      setStartEvent(null);
      const selectedId=Number(appStorage.getItem("patikayolcusu-selected-live-event-id"));
      const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
      const event=events.find(item=>item.id===selectedId&&item.published&&!item.cancelledAt&&!item.completedAt);
      if(!event){notify("Kişisel rota bulunamadı · Haritayı yeniden açın");return}
      rememberActiveEvent(event);
      setWalkActive(true);
      notify(`${event.name} kişisel yürüyüşü başladı`);
    } catch { notify("Yürüyüş başlatılamadı · Lütfen tekrar deneyin"); }
  };

  const completeActiveEvent = (capturedStats=endStats):WalkReportData|null => {
    let reportSaved=false;
    try {
      const events: ManagedEvent[] = JSON.parse(appStorage.getItem("patikayolcusu-events") || "[]");
      const storedId = Number(appStorage.getItem("patikayolcusu-active-event-id")||appStorage.getItem("patikayolcusu-selected-live-event-id"));
      const statsEventId=capturedStats?.eventId;
      const targetId=Number.isSafeInteger(storedId)&&storedId!==0?storedId:statsEventId;
      const activeEvent = events.find(event => event.id === targetId) || (selectedLiveEvent?.id===targetId?selectedLiveEvent:null);
      if (activeEvent) {
        const completedAt = new Date().toISOString();
        const profile=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}");
        const stats=capturedStats?.eventId===activeEvent.id?capturedStats:readLiveWalkStats();
        const durationSeconds=Math.max(stats?.durationSeconds||0,stats?.startedAt?Math.floor((Date.now()-stats.startedAt)/1000):0);
        const actualPoints=compactLiveRoutePoints(safeRoutePoints(stats?.points||[]));
        const completedRoutePoints=actualPoints.length>1?actualPoints:safeRoutePoints(activeEvent.routePoints||[]);
        const reportPoints=liveRouteDisplayPoints(completedRoutePoints).map(point=>[point.lon,point.lat]);
        const distanceKm=Number((stats?.distanceKm||0).toFixed(2));
        const movingDurationSeconds=Math.min(durationSeconds,stats?.movingDurationSeconds||0);
        const elevationProfile=stats?.elevationProfile||[];
        const eligibleParticipants=[...new Set([...approvedEventParticipants(activeEvent).map(response=>response.name),activeEvent.leadGuide,activeEvent.sweepGuide].filter(Boolean))];
        const report:WalkReportData={id:activeEvent.id,name:activeEvent.name,completedAt,distanceKm,durationSeconds,movingDurationSeconds,elevationGainM:Math.round(stats?.elevationGainM||0),minElevationM:Math.round(stats?.minElevationM||0),maxElevationM:Math.round(stats?.maxElevationM||0),averageSpeedKmh:Number((stats?.averageSpeedKmh||0).toFixed(1)),maxSpeedKmh:Number((stats?.maxSpeedKmh||0).toFixed(1)),routeType:activeEvent.routeType||"Tek yön",guideName:activeEvent.leadGuide,sweepName:activeEvent.sweepGuide,clubName,participantName:profile.name||currentParticipant,participantPhoto:profile.photo||"",participantGender:normalizeProfileGender(profile.gender)||"male",eligibleParticipants,points:reportPoints,elevationProfile,stepCount:stats?.stepCount||estimateSteps(distanceKm),stepSource:"estimated"};
        const reports:WalkReportData[]=JSON.parse(appStorage.getItem("patikayolcusu-walk-reports")||"[]");
        try{appStorage.setItem("patikayolcusu-walk-reports",JSON.stringify([report,...reports.filter(item=>item.id!==report.id)].slice(0,100)));reportSaved=true}catch{notify("Rapor bu cihazda saklanamadı; bu ekranda açılıyor.")}
        window.dispatchEvent(new Event("patikayolcusu-walk-reports-updated"));
        const completedEvent:ManagedEvent={...activeEvent,published:false,completedAt,route:completedRoutePoints.length>1?`${activeEvent.name} · canlı kaydedildi`:activeEvent.route,routePoints:completedRoutePoints,routeDistanceKm:distanceKm||activeEvent.routeDistanceKm};
        try{appStorage.setItem("patikayolcusu-events", JSON.stringify(events.some(event=>event.id===activeEvent.id)?events.map(event => event.id === activeEvent.id ? completedEvent : event):[completedEvent,...events]))}catch{notify("Etkinlik bu cihazda güncellenemedi; sunucuya eşitleniyor.")}
        if(activeEvent.id>0&&activeEvent.point!=="Kişisel rota")void apiFetch("/api/events",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"complete",event:completedEvent})}).then(response=>{if(!response.ok)notify("Yürüyüş raporu hazır; etkinliğin sunucu durumu eşitlenemedi. Kulüp bağlantısını kontrol edin.")}).catch(()=>notify("Yürüyüş raporu hazır; etkinliğin sunucu durumu eşitlenemedi. Kulüp bağlantısını kontrol edin."));
        void apiFetch("/api/routes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({routeKey:"walk-report:"+activeEvent.id,name:`${activeEvent.name} Rotası`,routeMode:"recorded",status:"completed",activity:"walk",routeType:activeEvent.routeType||"Tek yön",completedAt,distanceKm,durationSeconds,movingDurationSeconds,elevationGainM:Math.round(stats?.elevationGainM||0),minElevationM:Math.round(stats?.minElevationM||0),maxElevationM:Math.round(stats?.maxElevationM||0),averageSpeedKmh:Number((stats?.averageSpeedKmh||0).toFixed(1)),maxSpeedKmh:Number((stats?.maxSpeedKmh||0).toFixed(1)),guideName:activeEvent.leadGuide,points:completedRoutePoints.map(point=>[point.lon,point.lat,...(typeof point.ele==="number"?[point.ele]:[])]),elevationProfile,stepCount:stats?.stepCount||estimateSteps(distanceKm),metadata:{clubName,sweepName:activeEvent.sweepGuide,participantName:profile.name||currentParticipant,participantPhoto:profile.photo||"",participantGender:normalizeProfileGender(profile.gender)||"",eligibleParticipants}})}).catch(()=>{});
        if(activeEvent.point==="Kişisel rota"||activeEvent.id<=-1_000_000_000)appStorage.setItem("connecttrail-solo-walk","true");
        else appStorage.removeItem("connecttrail-solo-walk");
        window.dispatchEvent(new Event("patikayolcusu-events-updated"));
        notify(`${activeEvent.name} tamamlandı · Katılımcı raporu hazırlandı`);
        return report;
      }
    } catch { notify("Yürüyüş sonlandırıldı; rapor hazırlanırken hata oluştu."); return null; }
    finally {
      const cleared=clearLiveWalkState(appStorage,!reportSaved);
      void stopConnectTrailBackgroundTracking();
      window.dispatchEvent(new Event("patikayolcusu-walk-state-updated"));
      if(!cleared)notify("Yürüyüş kapatıldı; bazı yerel kayıtlar temizlenemedi. Sayfayı yenileyip tekrar kontrol edin.");
    }
    notify("Yürüyüş kapatıldı · Etkinlik kaydı bulunamadı, canlı konum paylaşımı durduruldu");
    return null;
  };

  const openTab = (next: Tab) => {
    if (role === "club" && next === "live") {
      notify("Canlı yürüyüş ekranı yalnızca etkinliğe atanmış rehberde açılır");
      return;
    }
    if (role === "club" && next === "profile") {
      try {
        const security = JSON.parse(appStorage.getItem("patikayolcusu-security") || "{}");
        const manager = security.manager || currentProfileName();
        if (manager !== currentProfileName()) {
          notify("Profil sayfasını yalnızca kulüp yöneticisi açabilir");
          return;
        }
      } catch { /* Varsayılan yönetici erişimi korunur. */ }
    }
    setTab(next);
  };

  const chooseAccount = (next: Role) => {
    if(next==='club'&&!clubManagementAllowed){notify('Kulüp yönetimi yalnızca yetkili kulüp yöneticilerine açıktır');return}
    setAccountType(next);
    setRole(next);
    setTab("home");
    try {
      appStorage.setItem("patikayolcusu-account-type", next);
      appStorage.setItem("patikayolcusu-active-view", next);
    } catch { /* Seçim bu oturumda çalışmaya devam eder. */ }
  };

  const switchView = (next: Role) => {
    if (next === "club" && !clubManagementAllowed) {
      notify("Kulüp yönetimine yalnızca doğrulanmış kulüp yetkisiyle geçilebilir");
      return;
    }
    setRole(next);
    setTab("home");
    try { appStorage.setItem("patikayolcusu-active-view", next); } catch { /* Görünüm bu oturumda korunur. */ }
    notify(next === "participant"
      ? (language === "en" ? "Switched to participant view" : "Katılımcı görünümüne geçildi")
      : (language === "en" ? "Switched to club management" : "Kulüp yönetimine geçildi"));
  };

  if (!authReady || !accountReady) return <main className="startup-screen" role="status"><h1>ConnectTrail</h1><p>Oturum kontrol ediliyor…</p></main>;
  if (recoverySession) return <><PageLanguage language={language}/><LanguageControl language={language} onChange={changeLanguage}/><RecoveryPasswordScreen onUpdate={updateRecoveredPassword} onClearError={()=>setAuthError("")} busy={authBusy} error={authError}/></>;
  if (verificationSession) return <><PageLanguage language={language}/><LanguageControl language={language} onChange={changeLanguage}/><PhoneVerificationScreen session={verificationSession} onVerified={async session=>{await enterVerifiedAccount(session)}} onCancel={()=>{void apiFetch("/api/auth/session",{method:"DELETE"});appStorage.removeItem(SUPABASE_SESSION_KEY);setVerificationSession(null);setAuthError("");setAuthNotice("")}}/></>;
  if (!authSession) return <><PageLanguage language={language}/><LanguageControl language={language} onChange={changeLanguage}/><LoginScreen onLogin={loginWithPhone} onSignup={signUp} onSendSignupCode={sendSignupCode} onSendPhoneLogin={sendPhoneLoginCode} onVerifyPhoneLogin={loginWithPhoneCode} onClearError={()=>setAuthError("")} busy={authBusy} error={authError} notice={authNotice}/></>;
  if (!serverSessionReady) return <main className="startup-screen" role="status"><h1>ConnectTrail</h1><p>Oturum kontrol ediliyor…</p></main>;
  if (role==="club"&&!clubMembershipChecked) return <main className="startup-screen" role="status"><h1>ConnectTrail</h1><p>Kulüp yetkisi doğrulanıyor…</p></main>;
  if (!role) return <><PageLanguage language={language}/><LanguageControl language={language} onChange={changeLanguage}/><RoleWelcome onChoose={chooseAccount} authNotice={authNotice}/></>;

  const nav = role === "club"
    ? [["home", "/nav-icons/clubs.png", "Panel"], ["events", "/nav-icons/events.png", "Etkinlik"], ["profile", "/nav-icons/profile.png", "Profil"]]
    : [["home", "/brand/patikayolcusu-app-icon.png", language === "en" ? "Home" : "Ana sayfa"], ["notifications", "/nav-icons/notifications.png", language === "en" ? "Notifications" : "Bildirimler"], ["applications", "/nav-icons/clubs.png", language === "en" ? "Clubs" : "Kulüpler"], ["profile", "/nav-icons/profile.png", language === "en" ? "Profile" : "Profil"]];

  return (<>
    <PageLanguage language={language}/>
    {authNotice&&<div className="auth-success-banner" role="status">✓ {authNotice}</div>}
    <main className={`app-shell ${role === "participant" ? "participant-app-mode" : ""} ${role === "participant" && tab === "home" ? "participant-home-mode" : ""} ${tab === "live" ? "map-mode" : ""}`}>
      <div className="global-account-area">
        <button type="button" className="participant-dashboard-profile" onClick={()=>setRoleMenuOpen(open=>!open)} aria-haspopup="menu" aria-expanded={roleMenuOpen} aria-label={language==="en"?"Account menu":"Hesap menüsü"}>
          {accountPhoto?<img src={accountPhoto} alt=""/>:<span>{currentParticipant.split(/\s+/).filter(Boolean).slice(0,2).map((part:string)=>part[0]).join("").toLocaleUpperCase("tr-TR")||"🥾"}</span>}
          <i aria-hidden="true"/>
        </button>
        {roleMenuOpen&&<div className="participant-account-menu global-account-menu" role="menu">
          <button type="button" role="menuitem" onClick={()=>{setRoleMenuOpen(false);if(role!=="participant")switchView("participant")}}>{language==="en"?"Participant":"Katılımcı"}</button>
          {clubManagementAllowed&&<button type="button" role="menuitem" onClick={()=>{setRoleMenuOpen(false);if(role!=="club")switchView("club")}}>{language==="en"?"Club":"Kulüp"}</button>}
          <button type="button" role="menuitem" onClick={()=>{setRoleMenuOpen(false);signOut()}}>{language==="en"?"Sign out":"Oturumu kapat"}</button>
        </div>}
      </div>
      {toast && <div className="toast">{`✓ ${toast}`}</div>}
      <section className="content">
        {tab === "home" && role === "participant" && <ParticipantHome language={language} participantName={currentParticipant} organizingClubName={clubName} organizingClubImage={clubImage} onStartWalk={()=>{setOpenWalkRouteCreator(true);setTab("routes")}} onOpenEvents={()=>setTab("events")} onOpenNotifications={()=>setTab("notifications")} onOpenRouteArchive={()=>{setProfilePanelRequest("routes");setTab("profile")}} onOpenEvent={(event)=>{try{const local:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");appStorage.setItem("patikayolcusu-events",JSON.stringify([event,...local.filter(item=>item.id!==event.id)]))}catch{appStorage.setItem("patikayolcusu-events",JSON.stringify([event]))}appStorage.removeItem("patikayolcusu-open-event-ref");appStorage.removeItem("patikayolcusu-open-event");setParticipantEventToOpen(event);setTab("events")}} />}
        {tab === "home" && role === "club" && <ClubHome go={setTab} notify={notify} />}
        {tab === "events" && (role === "club" ? <CreateEvent notify={notify} /> : <Events notify={notify} language={language} onOpenLive={openEventLiveMap} onOpenNotifications={()=>setTab("notifications")} userId={authSession.user?.id} initialEvent={participantEventToOpen} onInitialEventConsumed={()=>setParticipantEventToOpen(null)} />)}
        {tab === "applications" && (role === "club" ? <Applications notify={notify} /> : <Clubs notify={notify} language={language} />)}
        {tab === "announcements" && role === "club" && <Announcements notify={notify} onBack={() => setTab("home")} />}
        {tab === "notifications" && role === "participant" && <ParticipantNotifications notify={notify} onRead={refreshUnread} onOpenEvent={(item)=>{if(item.kind==="assignment"&&item.eventId!==undefined){openEventLiveMap(item.eventId);return}appStorage.setItem("patikayolcusu-open-event-ref",JSON.stringify({eventId:item.eventId,eventName:item.eventName}));setTab("events")}} />}
        {tab === "routes" && role === "participant" && <ParticipantRoutesPanel language={language} notify={notify} openCreator={openWalkRouteCreator} onCreatorOpened={()=>setOpenWalkRouteCreator(false)} onExit={()=>setTab("home")} />}
        {tab === "profile" && <Profile role={role} language={language} canManageClub={clubManagementAllowed} onSwitchView={switchView} notify={notify} onChangePassword={changeSignedInPassword} initialParticipantPanel={profilePanelRequest} onInitialPanelConsumed={()=>setProfilePanelRequest(null)} />}
        {tab === "live" && <><LiveMap eventOverride={selectedLiveEvent} guideAssignment={guideAssignment} active={walkActive} onGoHome={() => {const eventId=Number(appStorage.getItem("patikayolcusu-active-event-id")||appStorage.getItem("patikayolcusu-selected-live-event-id"));if(role==="participant"&&Number.isSafeInteger(eventId)&&eventId!==0)appStorage.setItem(LIVE_SCREEN_DISMISSED_EVENT_KEY,String(eventId));setTab("home")}} onStart={requestRouteStart} onStartSolo={beginSoloHistoryRoute} onEnd={() => {setEndStats(snapshotLiveWalkStats());setEndDialog(true)}} notify={notify} language={language} />{liveEventNotice&&<div className="live-load-notice" role="alert"><span>{liveEventNotice}</span><button type="button" onClick={()=>openEventLiveMap(Number(appStorage.getItem("patikayolcusu-selected-live-event-id")))}>Yenile</button></div>}</>}
      </section>
        {attendanceCheckOpen&&startEvent&&<div className="modal-back attendance-check-back"><section className="attendance-check-modal" role="dialog" aria-modal="true" aria-label={language==="en"?"Participant check":"Katılımcı kontrolü"}><header><div><p className="eyebrow">{language==="en"?"BEFORE THE HIKE":"YÜRÜYÜŞ ÖNCESİ"}</p><h2>{language==="en"?"Participant check":"Katılımcı kontrolü"}</h2><small>{startEvent.name}</small></div><button onClick={()=>{setAttendanceCheckOpen(false);setStartEvent(null);setAbsentParticipants([])}} aria-label={language==="en"?"Close":"Kapat"}>×</button></header><div className="attendance-check-note"><b>{language==="en"?"Mark only participants who did not arrive.":"Yalnızca yürüyüşe gelmeyenleri işaretleyin."}</b><span>{language==="en"?"Everyone left unmarked will be considered present.":"İşaretlenmeyen kişiler yürüyüşe katılmış kabul edilir."}</span></div><div className="attendance-check-summary"><span><b>{Math.max(0,attendanceCheckParticipants(startEvent).length-absentParticipants.length)}</b>{language==="en"?"Present":"Katılan"}</span><span className="absent"><b>{absentParticipants.length}</b>{language==="en"?"Absent":"Gelmedi"}</span></div><div className="attendance-check-list">{attendanceCheckParticipants(startEvent).map(response=>{const absent=absentParticipants.includes(response.name);return <article className={absent?"absent":""} key={response.userId||response.name}><div><span>{response.name.split(" ").map(part=>part[0]).join("").slice(0,2)}</span><strong>{response.name}</strong></div><button type="button" className={absent?"undo":""} onClick={()=>setAbsentParticipants(items=>absent?items.filter(name=>name!==response.name):[...items,response.name])}>{absent?(language==="en"?"Undo":"Geri al"):(language==="en"?"Absent":"Gelmedi")}</button></article>})}</div><button className="attendance-check-continue" onClick={()=>{const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");const checkedEvent={...startEvent,responses:startEvent.responses.map(response=>absentParticipants.includes(response.name)?{...response,absent:true}:{...response,absent:false})};appStorage.setItem("patikayolcusu-events",JSON.stringify(events.map(event=>event.id===checkedEvent.id?checkedEvent:event)));window.dispatchEvent(new Event("patikayolcusu-events-updated"));setStartEvent(checkedEvent);setAttendanceCheckOpen(false);setStartDialog(true)}}>{language==="en"?"Complete check and continue":"Kontrolü tamamla ve devam et"}</button></section></div>}

      {tab !== "live" && <nav className="bottom-nav">{nav.map(([id, icon, label])=><button key={id} className={tab===id?"active":""} onClick={()=>openTab(id as Tab)}><b className={`nav-icon ${icon.startsWith("/")?"nav-picture":""}`}>{icon.startsWith("/")?<img src={icon} alt="" aria-hidden="true"/>:icon}{id==="notifications"&&unreadCount>0&&<i>{unreadCount}</i>}</b><span>{label}</span></button>)}<LanguageControl inline language={language} onChange={changeLanguage}/></nav>}

      {startDialog && startEvent && <Modal title={startEvent.routePoints&&startEvent.routePoints.length>1?"Rotayı başlat":"Yeni rotayı kaydet"} text={`${startEvent.name} · ${approvedEventParticipants(startEvent).length} onaylı katılımcı + ${eventStaffCount(startEvent)} görevli = ${approvedEventParticipants(startEvent).length+eventStaffCount(startEvent)} kişi\n${startEvent.routePoints&&startEvent.routePoints.length>1?"Yürüyüşü bulunduğunuz yerden başlatabilirsiniz; GPS kaydı hemen başlar ve harita sizi rotanın en yakın noktasına yönlendirir.":"Rehber yürüdükçe GPS izi rota olarak oluşacak; katılımcılar ve artçı bu izi takip edecek."}`} confirm={startPending?"Etkinlik sunucuda doğrulanıyor…":startEvent.routePoints&&startEvent.routePoints.length>1?"Rotayı başlat ve bildir":"Rota kaydını başlat ve bildir"} busy={startPending} onCancel={() => { if(startPending)return;setStartDialog(false); setStartEvent(null); }} onConfirm={async() => {if(startPending)return;setStartPending(true);try{if(startEvent.id>0&&startEvent.point!=="Kişisel rota"){const response=await apiFetch("/api/events",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"live-start",event:startEvent})});if(!response.ok){let reason="Etkinlik sunucuda doğrulanamadı";try{const body=await response.json() as {error?:string;message?:string};reason=body.error||body.message||reason}catch{}throw new Error(`${reason} · Bağlantıyı kontrol edip yeniden deneyin`)}}const participantCount=approvedEventParticipants(startEvent).length;const announcements:Announcement[]=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]");const notice:Announcement={id:Date.now(),title:"Yürüyüş başladı",message:`${startEvent.name} başladı. Canlı konum ve SOS için uygulamadaki Canlı ekranını açın.`,sentAt:new Date().toISOString(),recipients:participantCount,eventId:startEvent.id,eventName:startEvent.name,kind:"announcement"};appStorage.setItem("patikayolcusu-announcements",JSON.stringify([notice,...announcements]));window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));rememberActiveEvent(startEvent);setWalkActive(true);setStartDialog(false);setStartEvent(null);notify(`${startEvent.routePoints&&startEvent.routePoints.length>1?"Rota":"Canlı rota kaydı"} başladı · ${participantCount} katılımcı + ${eventStaffCount(startEvent)} görevli`)}catch(error){notify(error instanceof Error?error.message:"Etkinlik sunucuda doğrulanamadı · Yeniden deneyin")}finally{setStartPending(false)}}} />}
      {endDialog && <Modal danger title="Rotayı sonlandır?" text={`${formatDuration(endStats?.durationSeconds||0)} · ${(endStats?.distanceKm||0).toLocaleString(language==="en"?"en-US":"tr-TR",{maximumFractionDigits:2})} km · ${endStats?.participantCount||0} katılımcı · Aktif SOS yok. Bulunduğunuz noktada sonlandırıldığında oluşan rota etkinliğe ve parkur arşivine kaydedilecek.`} confirm="Evet, yürüyüşü tamamla" onCancel={() => setEndDialog(false)} onConfirm={() => { const finalStats=snapshotLiveWalkStats()||endStats||readLiveWalkStats();const report=completeActiveEvent(finalStats);setWalkActive(false);setEndDialog(false);setEndStats(null);if(report)setWalkReport(report); }} />}
      {saveRouteDialog&&<SaveRouteModal stats={endStats} eventName={endStats?.eventName} onCancel={()=>{const report:WalkReportData|undefined=JSON.parse(appStorage.getItem("patikayolcusu-walk-reports")||"[]").find((item:WalkReportData)=>item.id===endStats?.eventId);setSaveRouteDialog(false);setEndStats(null);if(report)setWalkReport(report)}} onSaved={()=>{const report:WalkReportData|undefined=JSON.parse(appStorage.getItem("patikayolcusu-walk-reports")||"[]").find((item:WalkReportData)=>item.id===endStats?.eventId);setSaveRouteDialog(false);setEndStats(null);if(report)setWalkReport(report)}}/>}
      {walkReport&&<WalkReport report={walkReport} language={language} onClose={()=>{setWalkReport(null);setTab("profile")}} notify={notify}/>}
    </main></>);
}

function LoginScreen({onLogin,onSignup,onSendSignupCode,onSendPhoneLogin,onVerifyPhoneLogin,onClearError,busy,error,notice}:{onLogin:(email:string,password:string)=>Promise<void>;onSignup:(input:PhoneSignupInput,code:string)=>Promise<void>;onSendSignupCode:(phone:string)=>Promise<boolean>;onSendPhoneLogin:(phone:string)=>Promise<boolean>;onVerifyPhoneLogin:(phone:string,code:string)=>Promise<void>;onClearError:()=>void;busy:boolean;error:string;notice:string}){
  const [password,setPassword]=useState("");
  const [mode,setMode]=useState<"login"|"forgot"|"signup">("login");
  const [fullName,setFullName]=useState("");const [accountType,setAccountType]=useState<"participant"|"club">("participant");const [clubName,setClubName]=useState("");const [repeat,setRepeat]=useState("");
  const [phone,setPhone]=useState("");const [phoneCountry,setPhoneCountry]=useState("TR");const [phoneCode,setPhoneCode]=useState("");const [phoneStep,setPhoneStep]=useState<"phone"|"code">("phone");
  const [signupCode,setSignupCode]=useState("");const [signupStep,setSignupStep]=useState<"form"|"code">("form");
  const forgot=mode==="forgot";const signup=mode==="signup";const signupCodeStep=signup&&signupStep==="code";
  const normalizedPhone=composeAuthPhone(phoneCountry,phone);
  const validSignup=fullName.trim().length>=2&&Boolean(normalizedPhone)&&password.length>=8&&password===repeat&&(!signup||accountType!=="club"||clubName.trim().length>=2);
  const changeMode=(next:"login"|"forgot"|"signup")=>{setMode(next);setPhoneStep("phone");setPhoneCode("");setSignupStep("form");setSignupCode("");onClearError()};
  const submit=(event:React.FormEvent)=>{
    event.preventDefault();
    if(forgot){
      if(phoneStep==="phone"){if(normalizedPhone)void onSendPhoneLogin(normalizedPhone).then(sent=>{if(sent){setPhoneStep("code");setPhoneCode("")}})}
      else if(phoneCode.length===6)void onVerifyPhoneLogin(normalizedPhone||phone.trim(),phoneCode);
      return;
    }
    if(signup){
      if(signupStep==="form"){if(validSignup)void onSendSignupCode(normalizedPhone||phone.trim()).then(sent=>{if(sent){setSignupStep("code");setSignupCode("")}})}
      else if(signupCode.length===6)void onSignup({fullName,password,phone:normalizedPhone||phone.trim(),accountType,clubName},signupCode);
      return;
    }
    if(normalizedPhone&&password)void onLogin(normalizedPhone,password);
  };
  const submitDisabled=busy||(forgot?(phoneStep==="phone"?!normalizedPhone:phoneCode.length!==6):signupCodeStep?signupCode.length!==6:!normalizedPhone||(signup?!validSignup:!password));
  const phoneField=<div className="auth-phone-field"><span>Telefon numarası</span><div className="auth-phone-row"><select aria-label="Ülke kodu" value={phoneCountry} onChange={event=>{setPhoneCountry(event.target.value);if(error)onClearError()}}>{PHONE_COUNTRY_OPTIONS.map(country=><option key={country.isoCode} value={country.isoCode}>{country.label}</option>)}</select><input type="tel" inputMode="tel" autoComplete="tel-national" aria-label="Telefon numarası" value={phone} onChange={event=>{setPhone(event.target.value);if(error)onClearError()}} placeholder={phoneCountry==="TR"?"5XX XXX XX XX":"Numara"} required/></div></div>;
  return <main className="welcome auth-welcome">
    <div className="sun"/><div className="mountain m1"/><div className="mountain m2"/>
    <section className="welcome-card auth-card">
      <div className="logo-large connecttrail-wordmark"><img src="/brand/patikayolcusu-app-icon.png" alt="" aria-hidden="true"/><strong>CONNECT<em>TRAIL</em></strong></div>
      <p className="eyebrow">GÜVENLİ GİRİŞ</p>
      <h2>{forgot?(phoneStep==="phone"?"Telefonla giriş yapın":"SMS kodunu girin"):signupCodeStep?"SMS kodunu girin":signup?"Yeni hesap oluşturun":"Hesabınıza giriş yapın"}</h2>
      <p className="muted">{
        forgot
          ?(phoneStep==="phone"?"Şifrenizi unuttuysanız kayıtlı telefon numaranıza Netgsm ile 6 haneli giriş kodu gönderelim.":"Telefonunuza gönderilen 6 haneli kodu girin. Kod 5 dakika geçerlidir.")
          :signupCodeStep?"Telefonunuza gönderilen 6 haneli kodu girin. Hesabınız kod doğrulandıktan sonra oluşturulur; kod 5 dakika geçerlidir."
          :signup?"Bilgilerinizi doldurun; telefon numaranıza gönderilecek 6 haneli kodu doğruladıktan sonra hesabınız oluşturulur."
          :"Kayıtlı telefon numaranız ve şifrenizle giriş yapın."
      }</p>
      <form className="auth-form" onSubmit={submit}>
        {signup&&!signupCodeStep&&<><label>Ad Soyad<input autoComplete="name" value={fullName} onChange={event=>setFullName(event.target.value)} placeholder="Adınız Soyadınız" required/></label><fieldset className="auth-role-choice"><legend>Hesap türü</legend><label><input type="radio" checked={accountType==="participant"} onChange={()=>setAccountType("participant")}/> Katılımcı</label><label><input type="radio" checked={accountType==="club"} onChange={()=>setAccountType("club")}/> Kulüp yöneticisi</label></fieldset>{accountType==="club"&&<label>Kulüp adı<input value={clubName} onChange={event=>setClubName(event.target.value)} placeholder="Kulübünüzün adı" required/></label>}</>}
        {!forgot&&!signupCodeStep&&phoneField}
        {forgot&&(phoneStep==="phone"
          ?phoneField
          :<label>SMS kodu<input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={phoneCode} onChange={event=>{setPhoneCode(event.target.value.replace(/\D/g,"").slice(0,6));if(error)onClearError()}} placeholder="123456" required/></label>)}
        {signupCodeStep&&<label>SMS kodu<input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={signupCode} onChange={event=>{setSignupCode(event.target.value.replace(/\D/g,"").slice(0,6));if(error)onClearError()}} placeholder="123456" required/></label>}
        {!forgot&&!signupCodeStep&&<label>Şifre<input type="password" autoComplete={signup?"new-password":"current-password"} value={password} onChange={event=>{setPassword(event.target.value);if(error)onClearError()}} placeholder="Şifreniz" required/></label>}
        {signup&&!signupCodeStep&&<label>Şifre tekrar<input type="password" autoComplete="new-password" value={repeat} onChange={event=>setRepeat(event.target.value)} placeholder="Şifrenizi tekrar yazın" required/></label>}
        {error&&<div className="auth-error" role="alert">{error}</div>}
        {notice&&<div className="auth-success" role="status">✓ {notice}</div>}
        <button className="primary auth-submit" type="submit" aria-busy={busy} disabled={submitDisabled}>{busy?"Gönderiliyor…":forgot?(phoneStep==="phone"?"Doğrulama kodu gönder":"Kodla giriş yap"):signupCodeStep?"Kodu doğrula ve hesabı oluştur":signup?"Doğrulama kodu gönder":"Giriş yap"}</button>
        {signup&&!signupCodeStep&&<p className="auth-hint">Doğrulama kodu gönderilir; kodu doğruladıktan sonra hesabınız oluşturulur. Kod 5 dakika geçerlidir.</p>}
        {mode==="login"&&<><button className="auth-link" type="button" onClick={()=>changeMode("signup")}>Hesap oluştur</button><button className="auth-link" type="button" onClick={()=>changeMode("forgot")}>Şifremi unuttum</button></>}
        {forgot&&phoneStep==="code"&&<button className="auth-link" type="button" onClick={()=>{setPhoneStep("phone");setPhoneCode("");onClearError()}}>Numarayı değiştir / kodu tekrar gönder</button>}
        {signupCodeStep&&<button className="auth-link" type="button" onClick={()=>{setSignupStep("form");setSignupCode("");onClearError()}}>Numarayı değiştir / kodu tekrar gönder</button>}
        {(signup||forgot)&&<button className="auth-link" type="button" onClick={()=>changeMode("login")}>Giriş ekranına dön</button>}
      </form>
      <p className="secure">♢ Supabase e-posta + Netgsm SMS doğrulaması · v636</p>
    </section>
  </main>;
}

function PhoneVerificationScreen({session,initialPhone,initialStep,initialNotice,initialError,onVerified,onCancel}:{session:AccountSession;initialPhone?:string;initialStep?:"phone"|"code";initialNotice?:string;initialError?:string;onVerified:(session:AccountSession)=>Promise<void>;onCancel:()=>void}){
  const [phone,setPhone]=useState(initialPhone||"");
  const [phoneCountry,setPhoneCountry]=useState("TR");
  const normalizedPhone=composeAuthPhone(phoneCountry,phone);
  const [code,setCode]=useState("");
  const [step,setStep]=useState<"phone"|"code">(initialStep||"phone");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(initialError||"");
  const [notice,setNotice]=useState(initialNotice||"");
  const sendCode=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(busy)return;
    setBusy(true);setError("");setNotice("");
    try{
      if(!normalizedPhone)throw new Error("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.");
      const response=await apiFetch("/api/phone/send",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone:normalizedPhone})});
      const data=await response.json().catch(()=>({})) as {error?:string;verified?:boolean;phone?:string};
      if(!response.ok)throw new Error(data.error||"Doğrulama kodu gönderilemedi.");
      if(data.verified){await onVerified(session);return}
      setStep("code");setCode("");setNotice(`Doğrulama kodu ${data.phone||normalizedPhone} numarasına gönderildi.`);
    }catch(caught){setError(caught instanceof Error?caught.message:"Doğrulama kodu gönderilemedi.")}
    finally{setBusy(false)}
  };
  const verifyCode=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(busy)return;
    setBusy(true);setError("");setNotice("");
    try{
      const response=await apiFetch("/api/phone/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code})});
      const data=await response.json().catch(()=>({})) as {error?:string;verified?:boolean};
      if(!response.ok||!data.verified)throw new Error(data.error||"Kod doğrulanamadı.");
      await onVerified(session);
    }catch(caught){setError(caught instanceof Error?caught.message:"Kod doğrulanamadı.")}
    finally{setBusy(false)}
  };
  return <main className="welcome auth-welcome">
    <div className="sun"/><div className="mountain m1"/><div className="mountain m2"/>
    <section className="welcome-card auth-card">
      <div className="logo-large connecttrail-wordmark"><img src="/brand/patikayolcusu-app-icon.png" alt="" aria-hidden="true"/><strong>CONNECT<em>TRAIL</em></strong></div>
      <p className="eyebrow">TELEFON DOĞRULAMA</p>
      <h2>{step==="phone"?"Telefon numaranızı doğrulayın":"SMS kodunu girin"}</h2>
      <p className="muted">{step==="phone"?"Kayıt olduğunuz telefon numarasını yazın. Numaraya 6 haneli tek kullanımlık kod gönderilecek.":"Telefonunuza gönderilen 6 haneli kodu girin. Kod 5 dakika geçerlidir."}</p>
      <form className="auth-form" onSubmit={step==="phone"?sendCode:verifyCode}>
        {step==="phone"?<div className="auth-phone-field"><span>Telefon numarası</span><div className="auth-phone-row"><select aria-label="Ülke kodu" value={phoneCountry} onChange={event=>{setPhoneCountry(event.target.value);if(error)setError("")}}>{PHONE_COUNTRY_OPTIONS.map(country=><option key={country.isoCode} value={country.isoCode}>{country.label}</option>)}</select><input type="tel" inputMode="tel" autoComplete="tel-national" aria-label="Telefon numarası" value={phone} onChange={event=>{setPhone(event.target.value);if(error)setError("")}} placeholder={phoneCountry==="TR"?"5XX XXX XX XX":"Numara"} required/></div></div>:<label>Doğrulama kodu<input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event=>{setCode(event.target.value.replace(/\D/g,"").slice(0,6));if(error)setError("")}} placeholder="123456" required/></label>}
        {error&&<div className="auth-error" role="alert">{error}</div>}
        {notice&&<div className="auth-success" role="status">✓ {notice}</div>}
        <button className="primary auth-submit" type="submit" aria-busy={busy} disabled={busy||(step==="phone"?!normalizedPhone:code.length!==6)}>{busy?"Gönderiliyor…":step==="phone"?"Doğrulama kodu gönder":"Doğrula ve devam et"}</button>
        {step==="code"&&<button className="auth-link" type="button" onClick={()=>{setStep("phone");setCode("");setError("");setNotice("")}}>Numarayı değiştir / kodu tekrar gönder</button>}
        <button className="auth-link" type="button" onClick={onCancel} disabled={busy}>Vazgeç ve çıkış yap</button>
      </form>
      <p className="secure">♢ Netgsm OTP SMS doğrulaması · v636</p>
    </section>
  </main>;
}

function RecoveryPasswordScreen({onUpdate,onClearError,busy,error}:{onUpdate:(password:string)=>Promise<void>;onClearError:()=>void;busy:boolean;error:string}){
  const [password,setPassword]=useState("");
  const [repeat,setRepeat]=useState("");
  const localError=password&&password.length<8?"Yeni şifre en az 8 karakter olmalı.":repeat&&password!==repeat?"Yeni şifreler birbiriyle eşleşmiyor.":"";
  const submit=(event:React.FormEvent)=>{event.preventDefault();if(!localError&&password.length>=8&&password===repeat)void onUpdate(password)};
  return <main className="welcome auth-welcome">
    <div className="sun"/><div className="mountain m1"/><div className="mountain m2"/>
    <section className="welcome-card auth-card">
      <div className="logo-large connecttrail-wordmark"><img src="/brand/patikayolcusu-app-icon.png" alt="" aria-hidden="true"/><strong>CONNECT<em>TRAIL</em></strong></div>
      <p className="eyebrow">HESAP GÜVENLİĞİ</p><h2>Yeni şifrenizi belirleyin</h2>
      <p className="muted">Yeni şifreniz en az 8 karakter olmalıdır.</p>
      <form className="auth-form" onSubmit={submit}>
        <label>Yeni şifre<input type="password" autoComplete="new-password" value={password} onChange={event=>{setPassword(event.target.value);if(error)onClearError()}} placeholder="En az 8 karakter" required/></label>
        <label>Yeni şifre tekrar<input type="password" autoComplete="new-password" value={repeat} onChange={event=>{setRepeat(event.target.value);if(error)onClearError()}} placeholder="Yeni şifrenizi tekrar yazın" required/></label>
        {(error||localError)&&<div className="auth-error" role="alert">{error||localError}</div>}
        <button className="primary auth-submit" type="submit" aria-busy={busy} disabled={busy||password.length<8||password!==repeat}>{busy?"Şifre değiştiriliyor…":"Şifremi değiştir"}</button>
      </form>
    </section>
  </main>;
}

function RoleWelcome({onChoose,authNotice}:{onChoose:(r:Role)=>void;authNotice:string}) {
  return <main className="welcome">
    <div className="sun" /><div className="mountain m1" /><div className="mountain m2" />
    <section className="welcome-card">
      <div className="logo-large connecttrail-wordmark"><img src="/brand/patikayolcusu-app-icon.png" alt="" aria-hidden="true" /><strong>CONNECT<em>TRAIL</em></strong></div>
      {authNotice&&<div className="auth-success" role="status">✓ {authNotice}</div>}
      <p className="eyebrow">DOĞADA BİRLİKTE, GÜVENLE</p>
      <h2>Nasıl devam etmek istersiniz?</h2>
      <p className="muted">Bu seçim hesabınızın yetkilerini belirler. Kulüp hesabı doğrulama sonrasında yönetim ekranını açar.</p>
      <div className="role-grid">
        <button className="role-card" onClick={() => onChoose("participant")}><span className="role-icon">🥾</span><div><strong>Katılımcı olarak</strong><small>Yürüyüşleri keşfet, başvur ve ekibini canlı takip et.</small></div><b>→</b></button>
        <button className="role-card club" onClick={() => onChoose("club")}><span className="role-icon">⛰</span><div><strong>Kulüp olarak</strong><small>Etkinlik, başvuru ve canlı yürüyüşleri yönet.</small></div><b>→</b></button>
      </div>
      <p className="secure">♢ Tek hesap · Ortak güvenlik sistemi · Anlık senkronizasyon</p>
    </section>
  </main>;
}

function ClubHome({ go }: { go: (t: Tab) => void; notify:(message:string)=>void }) {
  const [pendingMemberCount,setPendingMemberCount]=useState(0);
  const [openEventId,setOpenEventId]=useState<number|null>(null);
  const [localEvents,setLocalEvents]=useState<ManagedEvent[]>([]);
  const [sharedEvents,setSharedEvents]=useState<ManagedEvent[]>([]);
  const [managerResponses,setManagerResponses]=useState<Array<{eventId:number;name:string;status:Attendance|"pending";approved?:boolean;userId?:string}>>([]);
  const clubImage=useClubImage();
  const [clubName,setClubName]=useState(defaultClubName);
  const [memberProfileNotice,setMemberProfileNotice]=useState<{name:string;message:string;updatedAt:string}|null>(null);
  const refreshPendingMembers=()=>{void apiFetch("/api/club-memberships?scope=manager",{headers:clubAuthHeaders(),cache:"no-store"}).then(async response=>{if(!response.ok)return;const data=await response.json() as {requests?:MemberRequest[]};setPendingMemberCount((data.requests||[]).filter(item=>item.status==="pending").length)}).catch(()=>{})};
  const refreshClubIdentity=()=>{setClubName(readSavedClubName())};
  const refreshMemberProfileNotice=()=>{try{const notices=JSON.parse(appStorage.getItem("patikayolcusu-club-admin-notifications")||"[]");setMemberProfileNotice(Array.isArray(notices)?notices[0]||null:null)}catch{setMemberProfileNotice(null)}};
  const refreshEvents=()=>{try{const events=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");setLocalEvents(Array.isArray(events)?events:[])}catch{setLocalEvents([])}};
  useEffect(()=>{let active=true;const refreshSharedEvents=()=>{if(document.visibilityState!=="visible")return;void apiFetch("/api/events",{cache:"no-store"}).then(response=>response.ok?response.json():[]).then(events=>{if(active&&Array.isArray(events))setSharedEvents(events)}).catch(()=>{})};const refresh=()=>{refreshEvents();refreshSharedEvents()};refresh();window.addEventListener("patikayolcusu-events-updated",refreshEvents);window.addEventListener("storage",refreshEvents);window.addEventListener("focus",refreshSharedEvents);document.addEventListener("visibilitychange",refreshSharedEvents);const timer=window.setInterval(refreshSharedEvents,30_000);return()=>{active=false;window.clearInterval(timer);window.removeEventListener("patikayolcusu-events-updated",refreshEvents);window.removeEventListener("storage",refreshEvents);window.removeEventListener("focus",refreshSharedEvents);document.removeEventListener("visibilitychange",refreshSharedEvents)}},[]);
  useEffect(()=>{let active=true;void apiFetch("/api/events?scope=manager",{headers:clubAuthHeaders(),cache:"no-store"}).then(response=>response.ok?response.json():[]).then(rows=>{if(active&&Array.isArray(rows))setManagerResponses(rows)}).catch(()=>{});return()=>{active=false}},[]);
  useEffect(()=>{refreshPendingMembers();window.addEventListener("patikayolcusu-member-requests-updated",refreshPendingMembers);window.addEventListener("storage",refreshPendingMembers);return()=>{window.removeEventListener("patikayolcusu-member-requests-updated",refreshPendingMembers);window.removeEventListener("storage",refreshPendingMembers)}},[]);
  useEffect(()=>{refreshClubIdentity();window.addEventListener("patikayolcusu-club-profile-updated",refreshClubIdentity);window.addEventListener("patikayolcusu-club-image-updated",refreshClubIdentity);window.addEventListener("storage",refreshClubIdentity);return()=>{window.removeEventListener("patikayolcusu-club-profile-updated",refreshClubIdentity);window.removeEventListener("patikayolcusu-club-image-updated",refreshClubIdentity);window.removeEventListener("storage",refreshClubIdentity)}},[]);
  useEffect(()=>{refreshMemberProfileNotice();window.addEventListener("patikayolcusu-club-admin-notifications-updated",refreshMemberProfileNotice);window.addEventListener("storage",refreshMemberProfileNotice);return()=>{window.removeEventListener("patikayolcusu-club-admin-notifications-updated",refreshMemberProfileNotice);window.removeEventListener("storage",refreshMemberProfileNotice)}},[]);
  useEffect(()=>{if(!memberProfileNotice)return;const elapsed=Date.now()-new Date(memberProfileNotice.updatedAt).getTime();const timer=window.setTimeout(()=>setMemberProfileNotice(null),Math.max(0,12000-elapsed));return()=>window.clearTimeout(timer)},[memberProfileNotice]);
  const openPendingMembers=()=>{sessionStorage.setItem("patikayolcusu-applications-view","members");go("applications")};
  const localIds=new Set(localEvents.map(event=>event.id));
  const upcomingEvents=sortClubEventsByDate([...localEvents,...sharedEvents.filter(event=>!localIds.has(event.id))].filter(event=>event.published&&!event.cancelledAt&&!event.completedAt&&event.rawDate>=currentLocalDate())).map(event=>{
    const localResponses=Array.isArray(event.responses)?event.responses:[];
    const remoteResponses=managerResponses.filter(response=>Number(response.eventId)===event.id).map(({eventId,...response})=>{void eventId;return response;});
    return {...event,responses:remoteResponses.length?remoteResponses:localResponses};
  });
  const featuredEvent=upcomingEvents[0];
  const clubParticipantCount=upcomingEvents.reduce((total,event)=>total+approvedEventParticipants(event).length,0);
  const eventResponseCount=upcomingEvents.reduce((total,event)=>total+eventParticipantResponses(event).filter(response=>(response.status==="joining"&&!response.approved)||response.status==="thinking").length,0);
  const assignedStaff=featuredEvent?Boolean(eventStaffRole(featuredEvent,currentProfileName())):false;
  if(featuredEvent&&openEventId===featuredEvent.id){
    const distance=featuredEvent.routeDistanceKm?`${featuredEvent.routeDistanceKm.toLocaleString("tr-TR",{maximumFractionDigits:1})} km`:"—";
    const routePoints=featuredEvent.routePoints||[];
    const weatherEvent:ParticipantEvent={id:featuredEvent.id,title:featuredEvent.name,date:featuredEvent.date,rawDate:featuredEvent.rawDate,point:featuredEvent.point||"",difficulty:calculateRouteDifficulty(featuredEvent.routeDistanceKm||0,personalRouteElevation(routePoints)?.gain||0,"walk"),distance,spots:"Yayında",routeType:featuredEvent.routeType||"Tek yön",routePoints,routeDistanceKm:featuredEvent.routeDistanceKm,durationMinutes:featuredEvent.durationMinutes||0,startTime:featuredEvent.time||"—",capacity:featuredEvent.capacity||"0",photos:featuredEvent.photos||[]};
    return <div className="page event-detail participant-event-detail club-event-preview"><button className="detail-back" onClick={()=>setOpenEventId(null)}>‹ Kulüp paneline dön</button>
      {!!featuredEvent.photos?.length&&<ParticipantEventPhotoSlider eventName={featuredEvent.name} photos={featuredEvent.photos} coverPhotoId={featuredEvent.coverPhotoId}/>}
      <div className={`detail-map-hero ${routePoints.length>1?"has-real-map":""}`}>{routePoints.length>1?<RealRouteMap points={routePoints}/>:<><div className="event-contours"/><svg viewBox="0 0 100 70" preserveAspectRatio="none" aria-hidden="true"><path d="M7 60 C17 52,19 39,31 42 S42 28,52 32 S67 25,72 15 S84 13,93 7"/></svg><span className="route-pin start">Başlangıç</span><span className="route-pin finish">{weatherEvent.routeType==="Gidiş-dönüş"?"Başlangıca dönüş":"Bitiş"}</span></>}<div className="detail-map-copy"><span>{featuredEvent.date.toLocaleUpperCase("tr-TR")}</span><h1>{featuredEvent.name}</h1><p>{clubName}</p></div><span className="detail-map-badge"><b>Yayında</b><small>{weatherEvent.routeType} · {distance}</small></span></div>
      <ParticipantEventWeather event={weatherEvent} language="tr"/>
      <div className="detail-facts"><div><strong>{distance}</strong><small>Mesafe</small></div><div><strong>{weatherEvent.difficulty}</strong><small>Zorluk</small></div><div><strong>{weatherEvent.routeType}</strong><small>Rota tipi</small></div><div><strong>{weatherEvent.durationMinutes?formatEventDuration(weatherEvent.durationMinutes):"—"}</strong><small>Ort. toplam süre</small></div><div><strong>{featuredEvent.time||"—"}</strong><small>Başlangıç</small></div><div><strong>{featuredEvent.capacity||"—"} + 2</strong><small>Katılımcı + görevli</small></div></div>
      <section className={`participant-fee-banner ${featuredEvent.feeAmount?"paid":"free"}`}><span>₺</span><div><small>ETKİNLİK KATILIM ÜCRETİ</small><strong>{featuredEvent.feeAmount?`${Number(featuredEvent.feeAmount).toLocaleString("tr-TR")} ₺ / kişi`:"Ücretsiz"}</strong><p>{featuredEvent.feeAmount?"Ödeme etkinlik sonunda kulübe elden yapılır.":"Bu etkinlik için katılım ücreti alınmıyor."}</p></div></section>
      <MeetingPointBanner point={featuredEvent.point} time={featuredEvent.time}/>
      {assignedStaff&&<div className="attendance-note attendance-approved club-assignment-readonly" role="status">✓ Bu etkinlikte {eventStaffRole(featuredEvent,currentProfileName())} olarak görevlisiniz.</div>}
      <section className="event-description"><h3>Etkinlik bilgileri</h3><p><strong>Ana rehber:</strong> {featuredEvent.leadGuide||"Belirtilmedi"}</p><p><strong>Artçı rehber:</strong> {featuredEvent.sweepGuide||"Belirtilmedi"}</p></section>

    </div>;
  }
  return <div className="page club-home-page">
    <div className="club-mobile-dashboard">
      <header className="club-mobile-hero">
        <div className="club-mobile-brand"><div className="avatar club-panel-logo" title={clubName}>{clubImage?<img src={clubImage} alt={`${clubName} logosu`}/>:<span aria-hidden="true">♧</span>}</div><div><p className="eyebrow">KULÜP PANELİ</p><h1>{clubName}</h1></div></div>
        <p className="club-mobile-greeting">Merhaba, {currentProfileName()}</p>
        <p className="club-mobile-subtitle">Etkinliklerini, katılımcılarını ve kulüp başvurularını buradan yönet.</p>
        <button className="club-mobile-create" onClick={()=>go("events")}><span>＋</span> Etkinlik oluştur <b>›</b></button>
      </header>
      <section className="club-mobile-stats" aria-label="Kulüp özeti">
        <article><span className="club-mobile-stat-icon">◷</span><small>Yayındaki etkinlik</small><strong>{upcomingEvents.length}</strong></article>
        <button onClick={openPendingMembers}><span className="club-mobile-stat-icon">♧</span><small>Üyelik başvurusu</small><strong>{pendingMemberCount}</strong></button>
        <article><span className="club-mobile-stat-icon">♙</span><small>Onaylı katılımcı</small><strong>{clubParticipantCount}</strong></article>
        <button onClick={()=>go("events")}><span className="club-mobile-stat-icon">⌛</span><small>Yanıt bekleyen</small><strong>{eventResponseCount}</strong></button>
      </section>
      {featuredEvent?<section className="club-mobile-featured"><div className="club-mobile-section-heading"><div><p className="eyebrow">SIRADAKİ YÜRÜYÜŞ</p><h2>Yayındaki etkinlik</h2></div><button onClick={()=>go("events")}>Tümünü gör ›</button></div><EventCard title={featuredEvent.name} meta={[featuredEvent.date,featuredEvent.time,featuredEvent.point].filter(Boolean).join(" · ")} spots="Yayında" routePoints={featuredEvent.routePoints||[]} distanceKm={featuredEvent.routeDistanceKm} hideStatus onClick={()=>setOpenEventId(featuredEvent.id)}/><div className="club-mobile-event-meta"><span>♙ {featuredEvent.leadGuide||"Rehber atanmadı"}</span><span>↟ {featuredEvent.sweepGuide||"Artçı atanmadı"}</span></div></section>:<section className="club-mobile-empty"><span>♧</span><strong>Henüz yayında etkinlik yok</strong><small>Yeni bir yürüyüş oluşturup katılımcılarınla paylaş.</small></section>}
      <section className="club-mobile-actions"><button onClick={()=>go("announcements")}><span>✉</span><div><strong>Duyurular</strong><small>Katılımcılara mesaj gönder</small></div><b>›</b></button><button onClick={openPendingMembers}><span>♧</span><div><strong>Üyelik başvuruları</strong><small>{pendingMemberCount?`${pendingMemberCount} başvuru incelenmeyi bekliyor`:"Başvuruları görüntüle"}</small></div><b>›</b></button></section>
      {memberProfileNotice&&<div className="member-profile-notice"><span>✓</span><div><strong>Üye profil güncellemesi</strong><p>{memberProfileNotice.message}</p><small>{new Intl.DateTimeFormat("tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(memberProfileNotice.updatedAt))}</small></div></div>}
    </div>
    <div className="club-desktop-dashboard">{featuredEvent&&<section className="club-featured-event"><p className="eyebrow">YAYINDAKİ ETKİNLİK</p><EventCard title={featuredEvent.name} meta={[featuredEvent.date,featuredEvent.time,featuredEvent.point].filter(Boolean).join(" · ")} spots="Yayında" routePoints={featuredEvent.routePoints||[]} distanceKm={featuredEvent.routeDistanceKm} onClick={()=>setOpenEventId(featuredEvent.id)}/></section>}<div className="page-intro"><div className="avatar club-panel-logo" title={clubName}>{clubImage?<img src={clubImage} alt={`${clubName} logosu`}/>:<span aria-hidden="true">♧</span>}</div><div className="club-panel-heading"><p className="eyebrow">KULÜP YÖNETİMİ</p><h1>{clubName}</h1></div></div>
    <div className="quick-grid compact-actions"><button onClick={() => go("events")}><i>＋</i><strong>Yeni etkinlik</strong><small>GPX rota dosyasıyla oluştur</small></button><button onClick={() => go("announcements")}><i>✉</i><strong>Duyurular</strong><small>Tüm katılımcılara toplu mesaj gönder</small></button><button className="pending-members-card" onClick={openPendingMembers}><i>⌛</i><strong>Onay bekleyenler</strong><small>{pendingMemberCount===0?"Bekleyen başvuru kalmadı":`${pendingMemberCount} kulüp üyelik başvurusu · İncele →`}</small></button></div>{memberProfileNotice&&<div className="member-profile-notice"><span>✓</span><div><strong>Üye profil güncellemesi</strong><p>{memberProfileNotice.message}</p><small>{new Intl.DateTimeFormat("tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(memberProfileNotice.updatedAt))}</small></div></div>}</div>
  </div>;
}

function Announcements({notify,onBack}:{notify:(s:string)=>void;onBack:()=>void}) {
  const [title,setTitle]=useState("");
  const [message,setMessage]=useState("");
  const [confirmOpen,setConfirmOpen]=useState(false);
  const [announcements,setAnnouncements]=useState<Announcement[]>([]);
  const [recipientCount,setRecipientCount]=useState(()=>{try{return JSON.parse(appStorage.getItem("patikayolcusu-guides")||"[]").length}catch{return 0}});
  useEffect(()=>{let active=true;const load=async()=>{const saved=appStorage.getItem("patikayolcusu-announcements");let local:Announcement[]=[];try{local=JSON.parse(saved||"[]")}catch{};try{const response=await apiFetch("/api/club-data",{cache:"no-store"});if(!response.ok)throw new Error("remote");const data=await response.json() as {announcements?:Announcement[];guides?:Guide[]};if(!active)return;const remote=Array.isArray(data.announcements)?data.announcements:[];if(Array.isArray(data.guides))setRecipientCount(data.guides.length);      const merged=mergeAnnouncements(local,remote);if(JSON.stringify(merged)!==JSON.stringify(local))appStorage.setItem("patikayolcusu-announcements",JSON.stringify(merged));setAnnouncements(merged.filter(item=>!item.eventId&&!item.recipientName&&(item.kind===undefined||item.kind==="announcement"||item.kind==="broadcast")))}catch{if(active)setAnnouncements(local.filter(item=>item.kind==="broadcast"||(!item.eventId&&!item.recipientName&&(item.kind===undefined||item.kind==="announcement"))))}};void load();return()=>{active=false}},[]);
  const requestSend=()=>{if(!title.trim()||!message.trim()){notify("Duyuru başlığı ve mesajı yazılmalı");return}setConfirmOpen(true)};
  const sendAnnouncement=async()=>{try{const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"announcement.create",title:title.trim(),message:message.trim(),recipients:recipientCount})});const result=await response.json() as {announcement?:Announcement;error?:string};if(!response.ok||!result.announcement)throw new Error(result.error||"Duyuru sunucuya kaydedilemedi");const next=result.announcement;const all:Announcement[]=[];try{all.push(...JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]"))}catch{};const merged=[next,...all.filter(item=>item.id!==next.id)];setAnnouncements(current=>[next,...current.filter(item=>item.id!==next.id)]);appStorage.setItem("patikayolcusu-announcements",JSON.stringify(merged));window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));setTitle("");setMessage("");setConfirmOpen(false);notify(`Duyuru ${recipientCount} katılımcıya kaydedildi`)}catch(error){notify(error instanceof Error?error.message:"Duyuru gönderilemedi · Bağlantıyı kontrol edin")}};
  const formatDate=(value:string)=>new Intl.DateTimeFormat("tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value));
  return <div className="page announcements-page">
    <button className="detail-back" onClick={onBack}>← Kulüp paneline dön</button>
    <div className="announcement-head"><div><p className="eyebrow">TOPLU İLETİŞİM</p><h1>Duyurular</h1><p className="muted">Kulübünüzdeki bütün katılımcılara tek seferde mesaj gönderin.</p></div><div className="recipient-badge"><b>{recipientCount}</b><span>katılımcı</span><small>Mesajı alacak</small></div></div>
    <section className="announcement-compose"><div className="compose-title"><span>✉</span><div><h2>Yeni duyuru</h2><p>Tüm katılımcılara uygulama bildirimi olarak iletilir.</p></div></div><label>Duyuru başlığı<input maxLength={70} placeholder="Örn. Pazar yürüyüşü hakkında" value={title} onChange={e=>setTitle(e.target.value)}/><small>{title.length}/70</small></label><label>Mesaj<textarea maxLength={500} rows={6} placeholder="Katılımcılara iletmek istediğiniz mesajı yazın..." value={message} onChange={e=>setMessage(e.target.value)}/><small>{message.length}/500</small></label><div className="send-summary"><span>● Tüm katılımcılar seçili</span><button className="primary" onClick={requestSend}>Duyuruyu gönder →</button></div></section>
    <section className="announcement-history"><div><p className="eyebrow">DUYURU GEÇMİŞİ</p><h2>Gönderilen mesajlar</h2></div>{announcements.length===0?<div className="empty-announcement"><span>✉</span><b>Henüz duyuru gönderilmedi</b><small>Gönderilen toplu mesajlar burada listelenecek.</small></div>:<div className="announcement-list">{announcements.map(item=><article key={item.id}><div className="sent-mark">✓</div><div><div className="announcement-meta"><strong>{item.title}</strong><span>Gönderildi</span></div><p>{item.message}</p><small>{formatDate(item.sentAt)} · {item.recipients} katılımcıya ulaştı</small></div></article>)}</div>}</section>
    {confirmOpen&&<Modal
      title="Duyuruyu gönderelim mi?"
      text={`“${title.trim()}” başlıklı mesaj ${recipientCount} katılımcının tamamına gönderilecek. Gönderildikten sonra geri alınamaz.`}
      confirm={`Evet, ${recipientCount} kişiye gönder`}
      onCancel={()=>setConfirmOpen(false)}
      onConfirm={sendAnnouncement}
    />}
  </div>;
}

function EventCard({title,meta,spots,attendance,approved,staffRole,routePoints=[],distanceKm,onClick,hideStatus}:{title:string;meta:string;spots:string;attendance?:Attendance;approved?:boolean;staffRole?:"Ana Rehber"|"Artçı Rehber";routePoints?:RoutePoint[];distanceKm?:number;onClick:()=>void;hideStatus?:boolean}) {
  const clubName=useClubName();
  const clubImage=useClubImage();
  const state=staffRole?"attendance-approved":attendance==="joining"?(approved?"attendance-approved":"attendance-pending"):attendance==="thinking"?"attendance-thinking":attendance==="not-joining"?"attendance-declined":"";
  const status=staffRole?assignedRoleMessage(staffRole):attendance==="joining"?(approved?"Katılımın onaylandı":"Katılım onayı bekliyor"):attendance==="thinking"?"Düşünüyorum":attendance==="not-joining"?"Katılmıyorum · Kararını değiştir":spots;
  const hasRoute=routePoints.length>1;
  return <button type="button" className={`participant-map-feature ${state} ${hasRoute?"has-route":"no-route"}`.trim()} onClick={onClick} aria-label={`${title} etkinlik ayrıntısını aç`}>{hasRoute&&<div className="participant-feature-map" aria-hidden="true"><RealRouteMap points={routePoints} interactive={false} showAttribution={false}/><span className="feature-route-ready"><i>{attendance?attendance==="joining"&&!approved?"!":"✓":"✓"}</i> {status}</span>{distanceKm&&<span className="feature-distance">{distanceKm.toLocaleString("tr-TR",{maximumFractionDigits:1})} km parkur</span>}</div>}<div className="participant-feature-info"><div className="feature-copy"><div className="feature-club-row">{clubImage&&<img src={clubImage} alt=""/>}<small className="feature-club">{clubName.toLocaleUpperCase("tr-TR")}</small></div><strong>{title}</strong><span>{meta}</span></div><div className="feature-status">{!hideStatus&&<small className={attendance?"attendance-status-label":""}>{status}</small>}<b>{attendance==="not-joining"?"Kararını değiştir":"Etkinliği incele"} <i>→</i></b></div></div></button>
}

function ParticipantNotifications({notify,onRead,onOpenEvent}:{notify:(s:string)=>void;onRead:()=>void;onOpenEvent:(item:Announcement)=>void}) {
  const clubName=useClubName();
  const clubImage=useClubImage();
  const [announcements,setAnnouncements]=useState<Announcement[]>([]);
  const [readIds,setReadIds]=useState<Array<number|string>>([]);
  const [selected,setSelected]=useState<Announcement|null>(null);
  const [clubLogoFailed,setClubLogoFailed]=useState(false);
  const [invitations,setInvitations]=useState<ClubInvitation[]>([]);
  const [rejecting,setRejecting]=useState<ClubInvitation|null>(null);
  const [confirmation,setConfirmation]=useState<AttendanceConfirmation|null>(null);
  const [cancellingConfirmation,setCancellingConfirmation]=useState(false);
  useEffect(()=>{
    let active=true;
    const load=async()=>{try {
      const all:Announcement[]=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]");
      const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
      const cleaned=all.flatMap(item=>{
        if(!isPublishedEventNotice(item))return [item];
        const event=events.find(entry=>entry.id===item.eventId)||(item.eventName?events.find(entry=>entry.name===item.eventName):events.find(entry=>item.message.startsWith(entry.name)));
        if(!event)return item.eventId!==undefined?[item]:[];
        return [{...item,eventId:event.id,eventName:event.name,title:event.cancelledAt?"Etkinlik iptal edildi":"Yeni etkinlik yayınlandı",message:eventNoticeMessage(event)}];
      });
      if(JSON.stringify(cleaned)!==JSON.stringify(all))appStorage.setItem("patikayolcusu-announcements",JSON.stringify(cleaned));
      let remoteAnnouncements:Announcement[]=[];let remoteInvitations:ClubInvitation[]=[];
      try{const response=await apiFetch("/api/club-data",{cache:"no-store"});if(response.ok){const data=await response.json() as {announcements?:Announcement[];invitations?:ClubInvitation[]};remoteAnnouncements=Array.isArray(data.announcements)?data.announcements:[];remoteInvitations=Array.isArray(data.invitations)?data.invitations:[]}}catch{}
      if(!active)return;
      const syncedAnnouncements=mergeAnnouncements(cleaned.filter(item=>!item.recipientName||item.recipientName===currentProfileName()),remoteAnnouncements);
      setAnnouncements(syncedAnnouncements);
      appStorage.setItem("patikayolcusu-announcements",JSON.stringify(syncedAnnouncements));
      setReadIds(JSON.parse(appStorage.getItem("patikayolcusu-read-announcements")||"[]"));
      const localInvitations:ClubInvitation[]=JSON.parse(appStorage.getItem("patikayolcusu-club-invitations")||"[]");
      const invitationMap=new Map<string,ClubInvitation>();[...localInvitations,...remoteInvitations].forEach(item=>invitationMap.set(String(item.id),item));
      const syncedInvitations=[...invitationMap.values()].sort((a,b)=>Date.parse(b.sentAt)-Date.parse(a.sentAt));setInvitations(syncedInvitations);appStorage.setItem("patikayolcusu-club-invitations",JSON.stringify(syncedInvitations));
      const savedConfirmation=appStorage.getItem("patikayolcusu-attendance-confirmation");
      if(savedConfirmation)setConfirmation(JSON.parse(savedConfirmation));
    } catch {}};const reloadRead=()=>{try{setReadIds(JSON.parse(appStorage.getItem("patikayolcusu-read-announcements")||"[]"))}catch{setReadIds([])}};void load();window.addEventListener("connecttrail-user-preferences-updated",reloadRead);return()=>{active=false;window.removeEventListener("connecttrail-user-preferences-updated",reloadRead)};
  },[]);
  useEffect(()=>setClubLogoFailed(false),[clubImage]);
  const formatDate=(value:string)=>new Intl.DateTimeFormat("tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value));
  const openMessage=(item:Announcement)=>{
    setSelected(item);
    if(!readIds.includes(item.id)){
      const next=[...readIds,item.id];
      setReadIds(next);
      void persistUserPreference("readAnnouncements",next);
      window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
      onRead();
      notify("Duyuru okundu olarak işaretlendi");
    }
  };
  const answerInvitation=async(invitation:ClubInvitation,status:"accepted"|"rejected")=>{
    if(typeof invitation.id==="string"){
      try{const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"invitation.respond",invitationId:invitation.id,status})});const result=await response.json() as {error?:string};if(!response.ok)throw new Error(result.error||"Davet yanıtı kaydedilemedi")}
      catch(error){notify(error instanceof Error?error.message:"Davet yanıtı sunucuya kaydedilemedi");return}
    }
    const respondedAt=new Date().toISOString();
    const next=invitations.map(item=>item.id===invitation.id?{...item,status,respondedAt}:item);
    setInvitations(next);appStorage.setItem("patikayolcusu-club-invitations",JSON.stringify(next));
    try{const guides:Guide[]=JSON.parse(appStorage.getItem("patikayolcusu-guides")||"[]");appStorage.setItem("patikayolcusu-guides",JSON.stringify(guides.map(guide=>guide.phone.replace(/\D/g,"")===invitation.phone.replace(/\D/g,"")?{...guide,pending:status!=="accepted",invitationStatus:status}:guide)))}catch{}
    window.dispatchEvent(new Event("patikayolcusu-invitations-updated"));onRead();setRejecting(null);
    notify(status==="accepted"?`${invitation.clubName} daveti kabul edildi · Profilini tamamlayabilirsin`:`${invitation.clubName} daveti reddedildi`);
  };
  const markAllRead=()=>{
    const next=announcements.map(item=>item.id);
    setReadIds(next);
    void persistUserPreference("readAnnouncements",next);
    window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
    onRead();
    notify("Tüm duyurular okundu olarak işaretlendi");
  };
  const updateConfirmation=(status:"confirmed"|"cancelled")=>{
    if(!confirmation)return;
    const next={...confirmation,status,respondedAt:new Date().toISOString()};
    setConfirmation(next);
    appStorage.setItem("patikayolcusu-attendance-confirmation",JSON.stringify(next));
    appStorage.setItem(`attendance-${confirmation.eventName}`,status==="confirmed"?"joining":"not-joining");
    window.dispatchEvent(new Event("patikayolcusu-attendance-confirmation-updated"));
    setCancellingConfirmation(false);
    notify(status==="confirmed"?"Katılım teyidin kulübe iletildi":`“${confirmation.eventName}” katılımın iptal edildi · Kulübe bildirildi`);
  };
  if(selected)return <div className="page notification-detail notification-nature"><button className="detail-back" onClick={()=>setSelected(null)}>← Bildirimlere dön</button><article><div className="message-club"><div className={`message-club-logo ${clubImage&&!clubLogoFailed?"has-image":""}`}>{clubImage&&!clubLogoFailed?<img src={clubImage} alt={`${clubName} logosu`} onError={()=>setClubLogoFailed(true)}/>:<span>{clubName.split(/\s+/).map(part=>part[0]).join("").slice(0,2).toLocaleUpperCase("tr-TR")}</span>}</div><div><strong>{clubName}</strong><small>{selected.kind==="assignment"?(selected.title.includes("Artçı")?"Artçı olarak atandı":"Rehber olarak atandı"):selected.kind==="attendance-invite"?"Etkinlik daveti":selected.kind==="approval"?"Katılım bildirimi":"Kulüp duyurusu"} · {formatDate(selected.sentAt)}</small></div></div><p className="eyebrow">{selected.kind==="assignment"?(selected.title.includes("Artçı")?"ARTÇI OLARAK ATANDI":"REHBER OLARAK ATANDI"):selected.kind==="attendance-invite"?"ETKİNLİK DAVETİ":selected.kind==="approval"?"ETKİNLİK ONAYI":"KULÜP DUYURUSU"}</p><h1>{selected.title}</h1><p className="message-body">{selected.message}</p>{selected.kind==="assignment"&&selected.eventId!==undefined&&<button className="primary notification-event-link" onClick={()=>onOpenEvent(selected)}>Canlı haritayı aç →</button>}<div className="read-confirm"><span aria-hidden="true">✓</span> Okundu</div><div className="notification-landscape" aria-hidden="true"><span/><i/></div></article></div>;
  const unread=announcements.filter(item=>!readIds.includes(item.id)).length;
  return <div className="page participant-notifications"><div className="notification-head"><div><p className="eyebrow">KULÜBÜNDEN HABERLER</p><h1>Bildirimler</h1><p className="muted">Kulüp davetlerini, etkinlik duyurularını ve mesajları burada görebilirsin.</p></div>{unread>0&&<button onClick={markAllRead}>Duyuruları okundu yap</button>}</div>
    {confirmation&&<section className={`attendance-confirmation-card ${confirmation.status}`}><div className="attendance-confirmation-head"><span>✓</span><div><small>KATILIM TEYİDİ</small><h2>{confirmation.eventName}</h2><p>{confirmation.eventDate} · {clubName}</p></div></div>{confirmation.status==="pending"?<><p>Katılımını kesinleştirmek için teyit verir misin?</p><div className="attendance-confirmation-actions"><button className="primary" onClick={()=>updateConfirmation("confirmed")}>Katılacağım</button><button onClick={()=>updateConfirmation("cancelled")}>Katılamayacağım</button></div></>:confirmation.status==="confirmed"?<><div className="confirmation-result">✓ Katılımın teyit edildi</div><button className="cancel-attendance-button" onClick={()=>setCancellingConfirmation(true)}>Katılımı iptal et</button></>:<div className="confirmation-result cancelled">Katılımın iptal edildi · Kulübe bildirildi</div>}</section>}
    {invitations.length>0&&<section className="invitation-section"><h2>Kulüp davetleri</h2>{invitations.map(item=><article key={item.id} className={`invitation-card ${item.status}`}><span className="notification-symbol">♧</span><div><strong>{clubName}</strong><p>Seni kulüp üyesi olmaya davet ediyor.</p><small>{formatDate(item.sentAt)} · {item.phone}</small>{item.status==="pending"?<div className="invitation-actions"><button className="primary" onClick={()=>answerInvitation(item,"accepted")}>Daveti kabul et</button><button onClick={()=>setRejecting(item)}>Reddet</button></div>:<span className={`invitation-result ${item.status}`}>{item.status==="accepted"?"✓ Davet kabul edildi":"Davet reddedildi"}</span>}</div></article>)}</section>}
    {announcements.length===0&&invitations.length===0&&!confirmation?<div className="notification-empty"><span>✉</span><h2>Henüz bildirimin yok</h2><p>Bir kulüp davet veya duyuru gönderdiğinde burada görünecek.</p></div>:announcements.length>0&&<div className="notification-list">{announcements.map(item=>{const isUnread=!readIds.includes(item.id);return <button key={item.id} className={isUnread?"unread":""} onClick={()=>openMessage(item)}><span className="notification-symbol">{item.kind==="assignment"?"♧":item.kind==="approval"?"✓":"✉"}</span><div><div className="notification-title"><strong>{item.title}</strong>{isUnread&&<i>Yeni</i>}</div><p>{item.message}</p><small>{clubName} · {formatDate(item.sentAt)}</small></div><b>›</b></button>})}</div>}
    {rejecting&&<Modal danger title="Kulüp daveti reddedilsin mi?" text={`${clubName} üyeliğine eklenmeyeceksin. Kulüp yalnızca daveti reddettiğini görecek; profil bilgilerin paylaşılmayacak.`} confirm="Evet, daveti reddet" cancelLabel="Vazgeç" onCancel={()=>setRejecting(null)} onConfirm={()=>answerInvitation(rejecting,"rejected")}/>} {cancellingConfirmation&&confirmation&&<Modal danger title="Katılım iptal edilsin mi?" text={`“${confirmation.eventName}” için ayırılan yerin boşalacak ve kulübe katılamayacağın bildirilecek.`} confirm="Evet, katılımımı iptal et" cancelLabel="Vazgeç, katılımım devam etsin" onCancel={()=>setCancellingConfirmation(false)} onConfirm={()=>updateConfirmation("cancelled")}/>}</div>;
}

function routeDistance(points:RoutePoint[]){let total=0;for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];const rad=Math.PI/180;const dLat=(b.lat-a.lat)*rad,dLon=(b.lon-a.lon)*rad;const h=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLon/2)**2;total+=6371*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h))}return total}

async function readGpxFile(file:File):Promise<{points:RoutePoint[];distanceKm:number}>{
  const xml=new DOMParser().parseFromString(await file.text(),"application/xml");
  if(xml.querySelector("parsererror"))throw new Error("invalid");
  const nodes=Array.from(xml.querySelectorAll("trkpt, rtept"));
  if(nodes.length<2)throw new Error("empty");
  const all=nodes.map(node=>({lat:Number(node.getAttribute("lat")),lon:Number(node.getAttribute("lon")),ele:node.querySelector("ele")?.textContent?Number(node.querySelector("ele")?.textContent):undefined})).filter(point=>Number.isFinite(point.lat)&&Number.isFinite(point.lon));
  if(all.length<2)throw new Error("empty");
  const stride=Math.max(1,Math.ceil(all.length/2500));
  const points=all.filter((_,index)=>index%stride===0||index===all.length-1);
  return {points,distanceKm:routeDistance(all)};
}

function currentLocalDate(){return istanbulToday(new Date())}
const eventDateHasPassed=(rawDate?:string)=>Boolean(rawDate&&/^\d{4}-\d{2}-\d{2}$/.test(rawDate)&&rawDate<currentLocalDate());

function CreateEvent({ notify }: {notify:(s:string)=>void}) {
  const clubName=useClubName();
  const clubImage=useClubImage();
  const clubGuides=useEventGuideOptions();
  useEffect(()=>{if(!clubGuides.length)return;setLeadGuide((previous:string)=>clubGuides.some(guide=>guide.name===previous)?previous:eventGuideDisplayName(previous))},[clubGuides]);
  const [formOpen,setFormOpen]=useState(false);
  const [file,setFile]=useState(""); const [routePoints,setRoutePoints]=useState<RoutePoint[]>([]); const [routeDistanceKm,setRouteDistanceKm]=useState(0); const [routeReading,setRouteReading]=useState(false); const [name,setName]=useState(""); const [date,setDate]=useState(currentLocalDate);
  const [meetingPoint,setMeetingPoint]=useState("Gebze Center ana giriş"); const [meetingTime,setMeetingTime]=useState("07:30"); const [capacity,setCapacity]=useState("");
  const [feeAmount,setFeeAmount]=useState("");
  const [leadGuide,setLeadGuide]=useState(currentProfileName()); const [sweepGuide,setSweepGuide]=useState("");
  const [editingId,setEditingId]=useState<number|null>(null); const [,setExpandedId]=useState<number|null>(null);
  const [routePreview,setRoutePreview]=useState<{name:string;file:string;points?:RoutePoint[];distanceKm?:number}|null>(null);
  const [routeArchiveOpen,setRouteArchiveOpen]=useState(false);
  const [routeType,setRouteType]=useState<RouteType>("Tek yön");
  const [durationText,setDurationText]=useState("04:30");
  const setDurationFromMinutes=(total:number)=>setDurationText(`${String(Math.floor(total/60)).padStart(2,"0")}:${String(total%60).padStart(2,"0")}`);
  const enteredDurationMinutes=()=>{const match=/^(\d{1,2}):(\d{2})$/.exec(durationText);return match&&Number(match[2])<60?Number(match[1])*60+Number(match[2]):NaN};
  const [cancelEvent,setCancelEvent]=useState<ManagedEvent|null>(null);
  const [cancelReasonType,setCancelReasonType]=useState<"weather"|"other">("weather");
  const [cancelReasonDetail,setCancelReasonDetail]=useState("");
  const [cancelPending,setCancelPending]=useState(false);
  const [publishConfirm,setPublishConfirm]=useState<ManagedEvent|null>(null);
  const [publishPending,setPublishPending]=useState(false);
  const [responseGroup,setResponseGroup]=useState<{eventId:number;status:"joining"|"thinking"}|null>(null);
  const [attendanceInviteBusy,setAttendanceInviteBusy]=useState<string|null>(null);
  const [attendanceInvited,setAttendanceInvited]=useState<Record<string,boolean>>({});
  const [photoManagerEventId,setPhotoManagerEventId]=useState<number|null>(null);
  const [archiveOpen,setArchiveOpen]=useState(false);
  const [archiveSearch,setArchiveSearch]=useState("");
  const [archiveReviewEventId,setArchiveReviewEventId]=useState<number|null>(null);
  const [discardArchiveCopy,setDiscardArchiveCopy]=useState<ManagedEvent|null>(null);
  const [archiveReviews,setArchiveReviews]=useState<ClubReview[]>([]);
  const [editingFromArchive,setEditingFromArchive]=useState(false);
  const [archivePublishSourceId,setArchivePublishSourceId]=useState<number|null>(null);
  const [publishAfterEdit,setPublishAfterEdit]=useState(false);
  const [cloneSource,setCloneSource]=useState<ManagedEvent|null>(null);
  const [pendingPhotos,setPendingPhotos]=useState<EventPhoto[]>([]);
  const [archivedRoutePhotos,setArchivedRoutePhotos]=useState<RoutePhoto[]>([]);
  const [archivePhotoSelections,setArchivePhotoSelections]=useState<Record<number,string>>({});
  const [now,setNow]=useState(()=>Date.now());
  const [created,setCreated]=useState<ManagedEvent[]>([]);
  const archivedEvents:ManagedEvent[]=[];
  useEffect(()=>{const saved=appStorage.getItem("patikayolcusu-events");if(saved){try{const parsed:ManagedEvent[]=JSON.parse(saved);const repaired=parsed.map(event=>{const normalized=event.published&&event.completedAt?{...event,completedAt:undefined}:event;const archivedPastEvent=normalized.published&&eventDateHasPassed(normalized.rawDate)?{...normalized,published:false,editedAt:normalized.editedAt||new Date().toISOString()}:normalized;const existingResponses=Array.isArray(archivedPastEvent.responses)?archivedPastEvent.responses:[];const participantResponses=eventParticipantResponses({...archivedPastEvent,responses:existingResponses});return participantResponses.length!==existingResponses.length?{...archivedPastEvent,responses:participantResponses as EventResponse[]}:{...archivedPastEvent,responses:existingResponses}});setCreated(repaired);if(repaired.some((event,index)=>event!==parsed[index])){appStorage.setItem("patikayolcusu-events",JSON.stringify(repaired));window.dispatchEvent(new Event("patikayolcusu-events-updated"))}}catch{}}},[]);
  useEffect(()=>{let active=true;const loadClubEvents=async()=>{try{const response=await apiFetch("/api/events?scope=manager-events",{headers:clubAuthHeaders(),cache:"no-store"});if(!response.ok)return;const remote=await response.json() as ManagedEvent[];if(!active||!Array.isArray(remote))return;let local:ManagedEvent[]=[];try{local=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]")}catch{}const remoteIds=new Set(remote.map(event=>event.id));const merged=[...remote.map(event=>{const localEvent=local.find(item=>item.id===event.id);const preserved=preserveLocalEventCompletion(event,localEvent);return {...preserved,responses:Array.isArray(preserved.responses)?preserved.responses:Array.isArray(localEvent?.responses)?localEvent.responses:[]}}),...local.filter(event=>!remoteIds.has(event.id))];appStorage.setItem("patikayolcusu-events",JSON.stringify(merged));setCreated(merged);window.dispatchEvent(new Event("patikayolcusu-events-updated"))}catch{/* Yerel etkinlikler çevrimdışı da gösterilir. */}};const refresh=()=>{if(document.visibilityState==="visible")void loadClubEvents()};void loadClubEvents();window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);const timer=window.setInterval(refresh,30_000);return()=>{active=false;window.clearInterval(timer);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh)}},[]);
  useEffect(()=>{created.filter(event=>event.published||Boolean(event.cancelledAt)||Boolean(event.completedAt)).forEach(event=>syncEventAnnouncement(event,false))},[created]);
  useEffect(()=>{let active=true;const merge=(local:ClubReview[],remote:ClubReview[])=>{const map=new Map<string,ClubReview>();[...remote,...local].forEach(item=>{if(item&&typeof item.event==="string")map.set(String(item.id??`${item.event}:${item.createdAt}`),item)});return[...map.values()]};const loadReviews=()=>{let local:ClubReview[]=[];try{const saved=appStorage.getItem("patikayolcusu-club-reviews");if(saved)local=JSON.parse(saved)}catch{}if(active&&local.length)setArchiveReviews(local);void apiFetch("/api/club-data",{cache:"no-store"}).then(async response=>{if(!response.ok)return;const data=await response.json() as {reviews?:ClubReview[]};if(!active||!Array.isArray(data.reviews))return;const merged=merge([],data.reviews);setArchiveReviews(merged)}).catch(()=>{})};loadReviews();window.addEventListener("patikayolcusu-reviews-updated",loadReviews);window.addEventListener("storage",loadReviews);return()=>{active=false;window.removeEventListener("patikayolcusu-reviews-updated",loadReviews);window.removeEventListener("storage",loadReviews)}},[]);
  useEffect(()=>{const loadPhotos=()=>{try{setArchivedRoutePhotos(JSON.parse(appStorage.getItem("patikayolcusu-live-route-photos")||"[]"))}catch{setArchivedRoutePhotos([])}};loadPhotos();window.addEventListener("patikayolcusu-route-photos-updated",loadPhotos);window.addEventListener("storage",loadPhotos);return()=>{window.removeEventListener("patikayolcusu-route-photos-updated",loadPhotos);window.removeEventListener("storage",loadPhotos)}},[]);
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),30_000);return()=>window.clearInterval(timer)},[]);
  const refreshManagerResponses=async()=>{
    const response=await apiFetch("/api/events?scope=manager",{headers:clubAuthHeaders(),cache:"no-store"});
    if(!response.ok){let message="Katılım listesi alınamadı";try{message=(await response.json() as {error?:string}).error||message}catch{}throw new Error(message)}
    const rows=await response.json() as Array<{eventId:number;userId?:string;name:string;status:Attendance;approved?:number}>;
    if(!Array.isArray(rows))throw new Error("Katılım listesi okunamadı");
    setCreated(current=>{
      const next=current.map(event=>!event.published?event:{...event,responses:rows.filter(row=>Number(row.eventId)===event.id).map(row=>({userId:row.userId,name:row.name,status:row.status,approved:Boolean(row.approved)}))});
      appStorage.setItem("patikayolcusu-events",JSON.stringify(next));
      window.dispatchEvent(new Event("patikayolcusu-events-updated"));
      return next;
    });
  };
  useEffect(()=>{const loadResponses=()=>{void refreshManagerResponses().catch(()=>{})};loadResponses();const timer=window.setInterval(loadResponses,20000);return()=>window.clearInterval(timer)},[]);
  const persist=(events:ManagedEvent[],syncRemote=true)=>{setCreated(events);appStorage.setItem("patikayolcusu-events",JSON.stringify(events));window.dispatchEvent(new Event("patikayolcusu-events-updated"));if(syncRemote)void apiFetch("/api/events",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({events})}).then(async response=>{if(!response.ok){let message="Etkinlik sunucuya kaydedilemedi";try{message=(await response.json() as {error?:string}).error||message}catch{}notify(message)}}).catch(()=>notify("Etkinlik sunucuya kaydedilemedi · Bağlantıyı kontrol edin"))};
  const persistRef=useRef(persist);
  persistRef.current=persist;
  useEffect(()=>{const pastPublished=created.filter(event=>event.published&&eventDateHasPassed(event.rawDate));if(!pastPublished.length)return;persistRef.current(created.map(event=>event.published&&eventDateHasPassed(event.rawDate)?{...event,published:false,editedAt:event.editedAt||new Date().toISOString()}:event))},[created,now]);
  const eventPhotoKey=(value:string)=>value.toLocaleLowerCase("tr-TR").replace(/[^a-z0-9çğıöşü]+/g,"").replace(/yürüyüşü|parkuru|rotası|rota/g,"");
  const eventArchivePhotos=(event:ManagedEvent)=>{const key=eventPhotoKey(event.name||"");const routePhotos=archivedRoutePhotos.filter(photo=>{const photoKey=eventPhotoKey(photo.routeName||"");const idMatches=photo.eventId===event.id||photo.eventId===event.archiveSourceId;return idMatches||Boolean(key&&photoKey&&(photoKey.includes(key)||key.includes(photoKey)))}).map(photo=>({id:photo.id,key:`route/${photo.id}`,url:photo.dataUrl,name:photo.ownerName||photo.guideName||"Etkinlik fotoğrafı",caption:`${photo.ownerRole||"Katılımcı"} · ${photo.ownerName||photo.guideName||"Üye"}`,uploadedAt:photo.capturedAt}));const combined=[...(event.archivePhotos||[]),...(event.photos||[]),...routePhotos];return combined.filter((photo,index)=>combined.findIndex(item=>item.id===photo.id)===index)};
  const applyRouteDurationEstimate=(distanceKm:number,elevationGainM=0)=>{const total=estimateEventDurationMinutes(distanceKm,elevationGainM);setDurationFromMinutes(total);return total};
  const chooseArchiveCover=(event:ManagedEvent,photo:EventPhoto)=>{const album=eventArchivePhotos(event);setArchivePhotoSelections(current=>({...current,[event.id]:photo.id}));if(created.some(item=>item.id===event.id))persist(created.map(item=>item.id===event.id?{...item,archivePhotos:album,archiveCoverPhotoId:photo.id,photos:resolveArchiveCopyPhotos(album,item.photos||[photo])}:item));notify("Fotoğraf etkinliğin yayın kapağı olarak seçildi")};
  const loadGpx=async(selected:File|null)=>{if(!selected)return;if(selected.size>20*1024*1024){notify("Rota dosyası en fazla 20 MB olabilir");return}setRouteReading(true);try{const parsed=await readGpxFile(selected);const elevationGain=calculateElevationStats(parsed.points.flatMap(point=>Number.isFinite(point.ele)?[point.ele as number]:[]))?.gain||0;const estimatedMinutes=applyRouteDurationEstimate(parsed.distanceKm,elevationGain);setFile(selected.name);setRoutePoints(parsed.points);setRouteDistanceKm(parsed.distanceKm);notify(`GPX okundu · ${parsed.points.length} rota noktası · ${parsed.distanceKm.toLocaleString("tr-TR",{maximumFractionDigits:1})} km · Tahmini süre ${formatEventDuration(estimatedMinutes)}`)}catch{setFile("");setRoutePoints([]);setRouteDistanceKm(0);notify("Seçilen dosyada GPX rota koordinatı bulunamadı · .gpx veya GPX içerikli .xml dosyası seçin")}finally{setRouteReading(false)}};
  const saveEventPhotos=(eventId:number,photos:EventPhoto[],coverPhotoId?:string)=>persist(created.map(event=>event.id===eventId?{...event,photos,coverPhotoId:coverPhotoId&&photos.some(photo=>photo.id===coverPhotoId)?coverPhotoId:photos[0]?.id}:event));
  const resetForm=()=>{setFormOpen(false);setEditingId(null);setEditingFromArchive(false);setPublishAfterEdit(false);setPhotoManagerEventId(null);setCloneSource(null);setPendingPhotos([]);setFile("");setRoutePoints([]);setRouteDistanceKm(0);setName("");setDate(currentLocalDate());setMeetingPoint("");setMeetingTime("07:30");setCapacity("");setFeeAmount("");setRouteType("Tek yön");setDurationText("00:00");setLeadGuide(currentProfileName()||"Kayhan Kopar");setSweepGuide("")};
  const openCreateForm=()=>{setEditingId(null);setEditingFromArchive(false);setPublishAfterEdit(false);setPhotoManagerEventId(null);setCloneSource(null);setPendingPhotos([]);setFile("");setRoutePoints([]);setRouteDistanceKm(0);setName("");setDate(currentLocalDate());setMeetingPoint("");setMeetingTime("07:30");setCapacity("");setFeeAmount("");setRouteType("Tek yön");setDurationText("00:00");setLeadGuide(currentProfileName()||"Kayhan Kopar");setSweepGuide("");setArchiveOpen(false);setFormOpen(true);window.scrollTo({top:0,behavior:"smooth"})};
  const cancelEventForm=()=>{if(editingFromArchive&&editingId!==null){persist(created.filter(event=>event.id!==editingId));resetForm();setArchiveOpen(true);notify("Düzenlemeden vazgeçildi · Eski arşiv kaydı geri getirildi");return}resetForm()};
  const editEvent=(event:ManagedEvent,willPublish=false)=>{const total=event.durationMinutes||0;setFormOpen(true);setEditingId(event.id);setPublishAfterEdit(willPublish);setExpandedId(event.id);setName(event.name);setDate(event.rawDate);setMeetingPoint(event.point);setMeetingTime(event.time);setCapacity(event.capacity);setFeeAmount(event.feeAmount?String(event.feeAmount):"");setFile(event.route);setRoutePoints(event.routePoints||[]);setRouteDistanceKm(event.routeDistanceKm||0);setRouteType(event.routeType||"Tek yön");setDurationFromMinutes(total);setLeadGuide(event.leadGuide||currentProfileName());setSweepGuide(event.sweepGuide||"");window.scrollTo({top:0,behavior:"smooth"})};
  const openEventDetail=(event:ManagedEvent)=>{const total=event.durationMinutes||0;setFormOpen(true);setEditingFromArchive(false);setPublishAfterEdit(false);setExpandedId(event.id);setEditingId(event.id);setName(event.name);setDate(event.rawDate);setMeetingPoint(event.point);setMeetingTime(event.time);setCapacity(event.capacity);setFeeAmount(event.feeAmount?String(event.feeAmount):"");setFile(event.route);setRoutePoints(event.routePoints||[]);setRouteDistanceKm(event.routeDistanceKm||0);setRouteType(event.routeType||"Tek yön");setDurationFromMinutes(total);setLeadGuide(event.leadGuide||currentProfileName());setSweepGuide(event.sweepGuide||"");setCancelEvent(null);if(event.published&&!event.cancelledAt&&!event.completedAt)appStorage.setItem("patikayolcusu-selected-live-event-id",String(event.id));window.scrollTo({top:0,behavior:"smooth"})};
  const editArchivedEvent=(event:ManagedEvent)=>{
    const album=eventArchivePhotos(event);const selectedId=event.archiveCoverPhotoId||archivePhotoSelections[event.id]||event.coverPhotoId||album[0]?.id;const photos=resolveArchiveCopyPhotos(album,event.photos);const coverPhotoId=photos[0]?.id;
    const workingCopy=event.archiveWorkingCopy?{...event,archivePhotos:album,archiveCoverPhotoId:selectedId,photos,coverPhotoId}:{...event,id:Date.now(),published:false,publishedAt:undefined,cancelledAt:undefined,completedAt:undefined,editedAt:new Date().toISOString(),responses:[],archivePhotos:album,archiveCoverPhotoId:selectedId,photos,coverPhotoId,archiveWorkingCopy:true,archiveSourceId:event.id,clonedFrom:`${event.date} tarihli “${event.name}” arşiv kaydı`};
    if(!event.archiveWorkingCopy)persist([workingCopy,...created]);
    else if(photos.length!==(event.photos||[]).length||coverPhotoId!==event.coverPhotoId)persist(created.map(item=>item.id===event.id?workingCopy:item));
    setEditingFromArchive(true);setArchiveOpen(false);editEvent(workingCopy,false)
  };
  const confirmDiscardArchiveCopy=()=>{if(!discardArchiveCopy)return;persist(created.filter(event=>event.id!==discardArchiveCopy.id));setDiscardArchiveCopy(null);notify("Yayınlamaktan vazgeçildi · Eski arşiv kaydı korundu")};
  const useArchivedRoute=(route:SavedRoute)=>{setFile(`${route.name}.kayıtlı-parkur`);const points=savedRouteMapPoints(route);const distanceKm=route.distanceKm||routeDistance(points);const estimatedMinutes=applyRouteDurationEstimate(distanceKm,route.elevationGainM||0);setRoutePoints(points);setRouteDistanceKm(distanceKm);setRouteType(route.routeType||"Tek yön");if(!name.trim())setName(route.name);setRouteArchiveOpen(false);notify(`${route.name} yüklendi · Tahmini süre ${formatEventDuration(estimatedMinutes)}`)};
  const restoreArchiveRecord=(event:ManagedEvent,willPublish=false)=>{const album=eventArchivePhotos(event);const selectedId=event.archiveCoverPhotoId||archivePhotoSelections[event.id]||event.coverPhotoId||album[0]?.id;const photos=resolveArchiveCopyPhotos(album,event.photos);const coverPhotoId=photos[0]?.id;const restored:ManagedEvent={...event,id:Date.now(),published:false,publishedAt:undefined,cancelledAt:undefined,completedAt:undefined,editedAt:new Date().toISOString(),responses:[],archivePhotos:album,archiveCoverPhotoId:selectedId,photos,coverPhotoId,archiveWorkingCopy:true,archiveSourceId:event.id,clonedFrom:`${event.date} tarihli “${event.name}” arşiv kaydı`};persist([restored,...created]);setEditingFromArchive(true);setArchiveOpen(false);editEvent(restored,willPublish)};
  const openPhotosInForm=()=>{if(editingId){setPhotoManagerEventId(editingId);return}if(!name.trim()){notify("Önce etkinlik adını yazın");return}const totalDuration=enteredDurationMinutes();if(!Number.isFinite(totalDuration)||totalDuration<1){notify("Yürüyüş süresini SS:DD biçiminde girin");return}const newId=Date.now();const prettyDate=new Intl.DateTimeFormat("tr-TR",{day:"numeric",month:"long",year:"numeric"}).format(new Date(`${date}T12:00:00`));const draft:ManagedEvent={id:newId,name:name.trim(),date:prettyDate,rawDate:date,time:meetingTime,point:meetingPoint,capacity,feeAmount:Math.max(0,Number(feeAmount)||0),feePayment:"Etkinlik sonunda elden",route:file||"",routePoints,routeDistanceKm,routeType,durationMinutes:Math.max(1,totalDuration),leadGuide,sweepGuide,leadGuideUserId:clubGuides.find(guide=>guide.name===leadGuide)?.userId,sweepGuideUserId:clubGuides.find(guide=>guide.name===sweepGuide)?.userId,published:false,responses:[],photos:[]};persist([draft,...created]);setEditingId(newId);setExpandedId(newId);setPhotoManagerEventId(newId)};
  const saveEvent=()=>{if(!name.trim()||!date||!meetingPoint.trim()){notify("Etkinlik adı, tarih ve buluşma noktasını tamamlayın");return}if(leadGuide===sweepGuide){notify("Ana rehber ve artçı farklı kişiler olmalı");return}const totalDuration=enteredDurationMinutes();if(!Number.isFinite(totalDuration)||totalDuration<1){notify("Yürüyüş süresini SS:DD biçiminde girin");return}const prettyDate=new Intl.DateTimeFormat("tr-TR",{day:"numeric",month:"long",year:"numeric"}).format(new Date(`${date}T12:00:00`));const normalizedFee=Math.max(0,Number(feeAmount)||0);const returnToArchive=editingFromArchive;if(editingId){const savedAt=new Date().toISOString();persist(created.map(e=>e.id===editingId?{...e,name,date:prettyDate,rawDate:date,time:meetingTime,point:meetingPoint,capacity,feeAmount:normalizedFee,feePayment:"Etkinlik sonunda elden",route:file||e.route,routePoints:routePoints.length?routePoints:e.routePoints,routeDistanceKm:routeDistanceKm||e.routeDistanceKm,routeType,durationMinutes:totalDuration,leadGuide,sweepGuide,leadGuideUserId:clubGuides.find(guide=>guide.name===leadGuide)?.userId,sweepGuideUserId:clubGuides.find(guide=>guide.name===sweepGuide)?.userId,editedAt:savedAt}:e));setExpandedId(editingId);notify("Değişiklikler ve ücret bilgisi kaydedildi · Arşivde en üste taşındı")}else{const newId=Date.now();const newEvent:ManagedEvent={id:newId,name,date:prettyDate,rawDate:date,time:meetingTime,point:meetingPoint,capacity,feeAmount:normalizedFee,feePayment:"Etkinlik sonunda elden",route:file||"",routePoints,routeDistanceKm,routeType,durationMinutes:totalDuration,leadGuide,sweepGuide,leadGuideUserId:clubGuides.find(guide=>guide.name===leadGuide)?.userId,sweepGuideUserId:clubGuides.find(guide=>guide.name===sweepGuide)?.userId,published:false,responses:[],photos:pendingPhotos,coverPhotoId:pendingPhotos[0]?.id,clonedFrom:cloneSource?`${cloneSource.date} tarihli “${cloneSource.name}”`:undefined};persist([newEvent,...created]);setExpandedId(newId);notify(cloneSource?"Arşivden yeni etkinlik taslağı oluşturuldu":"Etkinlik taslak olarak oluşturuldu · Kontrol edip yayınlayın")}resetForm();if(returnToArchive){setArchiveOpen(true)}else{window.setTimeout(()=>document.getElementById("event-publish-flow")?.scrollIntoView({behavior:"smooth",block:"center"}),100)}};
  const publishEvent=(id:number)=>{const event=created.find(e=>e.id===id);if(event)setPublishConfirm(event)};
  const confirmPublishEvent=async()=>{
    if(!publishConfirm||publishPending)return;
    setPublishPending(true);
    try{
    const responses:EventResponse[]=[];
    const publishedAt=new Date().toISOString();
    let publishedEvent:ManagedEvent;
    let nextEvents:ManagedEvent[];
    const archiveAlbum=(publishConfirm.archiveWorkingCopy||publishConfirm.archivePhotos?.length)?eventArchivePhotos(publishConfirm):[];
    const publishPhotos=resolveArchiveCopyPhotos(archiveAlbum,publishConfirm.photos);
    const publishCoverId=resolvePublishedCover(archiveAlbum,publishPhotos,[publishConfirm.coverPhotoId]);
    if(archivePublishSourceId!==null){
      const newId=Date.now();
      publishedEvent={...publishConfirm,id:newId,published:true,publishedAt,cancelledAt:undefined,completedAt:undefined,editedAt:undefined,responses:[],archiveWorkingCopy:undefined,archiveSourceId:undefined,photos:publishPhotos,coverPhotoId:publishCoverId,clonedFrom:`${publishConfirm.date} tarihli “${publishConfirm.name}” arşiv kaydı`};
      nextEvents=[publishedEvent,...created];
    }else{
      const id=publishConfirm.id;
      publishedEvent={...publishConfirm,published:true,publishedAt,cancelledAt:undefined,completedAt:undefined,editedAt:undefined,archiveWorkingCopy:undefined,archiveSourceId:undefined,responses,photos:publishPhotos,coverPhotoId:publishCoverId};
      nextEvents=created.map(event=>event.id===id?publishedEvent:event);
    }
    const response=await apiFetch("/api/events",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"publish",event:publishedEvent})});
    if(!response.ok){let message="Etkinlik diğer üyelere gönderilemedi";try{message=(await response.json() as {error?:string}).error||message}catch{}throw new Error(message)}
    persist(nextEvents,false);
    setExpandedId(publishedEvent.id);
    setArchivePublishSourceId(null);
    notify(archivePublishSourceId!==null?"Yeni etkinlik yayınlandı · Eski kayıt arşivde korundu":publishConfirm.archiveWorkingCopy?"Düzenlenen etkinlik yayınlandı · Çalışma kopyası arşivden kaldırıldı":"Etkinlik yayınlandı · Yayındaki Etkinlikler listesine eklendi");
    syncEventAnnouncement(publishedEvent,true);
    let announcements:Announcement[]=[];
    try{announcements=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]")}catch{}
    const assignmentNotices:Announcement[]=[
      ...(publishedEvent.leadGuide?[{id:Date.now()+11,title:assignedRoleMessage("Ana Rehber"),message:`${publishedEvent.name} yürüyüşünde ${assignedRoleMessage("Ana Rehber").toLocaleLowerCase("tr-TR")}. ${publishedEvent.date} · ${publishedEvent.time}. Yürüyüşü etkinlik günü Canlı haritadan başlatabilirsiniz.`,sentAt:publishedAt,recipients:1,recipientName:publishedEvent.leadGuide,eventId:publishedEvent.id,eventName:publishedEvent.name,kind:"assignment" as const}]:[]),
      ...(publishedEvent.sweepGuide?[{id:Date.now()+12,title:assignedRoleMessage("Artçı Rehber"),message:`${publishedEvent.name} yürüyüşünde ${assignedRoleMessage("Artçı Rehber").toLocaleLowerCase("tr-TR")}. ${publishedEvent.date} · ${publishedEvent.time}. Ana rehber yürüyüşü başlattığında canlı takip ekranınız açılacaktır.`,sentAt:publishedAt,recipients:1,recipientName:publishedEvent.sweepGuide,eventId:publishedEvent.id,eventName:publishedEvent.name,kind:"assignment" as const}]:[])
    ];
    appStorage.setItem("patikayolcusu-announcements",JSON.stringify(mergeAnnouncements(announcements,assignmentNotices)));
    window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
    setPublishConfirm(null);setArchiveOpen(false);setNow(Date.now());
    }catch(error){notify(error instanceof Error?`${error.message} · Bağlantıyı kontrol edip yeniden deneyin`:"Etkinlik diğer üyelere gönderilemedi · Bağlantıyı kontrol edip yeniden deneyin")}
    finally{setPublishPending(false)}
  };
  const confirmEventCancellation=async()=>{
    if(!cancelEvent||cancelPending)return;
    const cancellationReason=cancelReasonType==="weather"?"Hava koşulları":cancelReasonDetail.trim();
    if(!cancellationReason){notify("İptal nedeni belirtilmelidir");return}
    setCancelPending(true);
    try{
      const response=await apiFetch("/api/events",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"cancel",eventId:cancelEvent.id,reason:cancellationReason})});
      if(!response.ok)throw new Error("İptal sunucuya kaydedilemedi");
      const cancelledAt=new Date().toISOString();
      const cancelled={...cancelEvent,published:false,cancelledAt,cancellationReason};
      persist(created.map(e=>e.id===cancelEvent.id?cancelled:e));
      syncEventAnnouncement(cancelled,true);setCancelEvent(null);setCancelReasonType("weather");setCancelReasonDetail("");setExpandedId(null);setEditingId(null);
      notify(`Etkinlik iptal edildi · Neden: ${cancellationReason} · Katılımcılara uygulama bildirimi gönderildi`)
    }catch{notify("Etkinlik sunucuya iletilemedi · Bağlantıyı kontrol edip yeniden deneyin")}finally{setCancelPending(false)}
  };
  const createParticipantPdf=(event:ManagedEvent)=>{
    const pdfCopy=participantPdfCopy();
    const pdfEventDate=event.rawDate?new Intl.DateTimeFormat(pdfCopy.locale,{day:"numeric",month:"long",year:"numeric"}).format(new Date(`${event.rawDate}T12:00:00`)):event.date;
    const confirmed=approvedEventParticipants(event);
    if(!confirmed.length){notify("PDF için onaylı katılımcı bulunmuyor");return}
    const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[char]||char));
    const rows=confirmed.map((response,index)=>{const detail=getParticipantPdfDetail(response.name);return `<tr><td>${index+1}</td><td>${escapeHtml(response.name)}</td><td>${escapeHtml(detail.phone)}</td><td>${escapeHtml(detail.identity)}</td><td></td></tr>`}).join("");
    const emptyRows=Array.from({length:4},(_,index)=>`<tr class="empty"><td>${confirmed.length+index+1}</td><td></td><td></td><td></td><td></td></tr>`).join("");
    const logo=clubImage?`<img src="${clubImage}" alt="Kulüp logosu"/>`:`<div class="logo-fallback">İP</div>`;
    const programIcon=`${window.location.origin}/brand/patikayolcusu-app-icon.png`;
    openPdfPage(`<!doctype html><html lang="${pdfCopy.lang}"><head><meta charset="utf-8"><title>${escapeHtml(event.name)} ${pdfCopy.title}</title><style>@page{size:A4 landscape;margin:14mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#075f3f;margin:0;position:relative}.pdf-watermark{position:fixed;left:50%;top:50%;width:277mm;height:190mm;object-fit:contain;transform:translate(-50%,-50%);opacity:.075;z-index:0;pointer-events:none}.pdf-content{position:relative;z-index:1}.head{display:flex;align-items:center;gap:18px;border-bottom:3px solid #0a8f5b;padding-bottom:14px}.head>img,.logo-fallback,.program-icon{width:72px;height:72px;border-radius:50%;object-fit:cover}.program-icon{margin-left:auto}.logo-fallback{display:grid;place-items:center;background:#0a8f5b;color:white;font-size:24px;font-weight:800}.head h1{margin:0;font-size:23px}.head p{margin:5px 0 0;color:#3c785e;font-size:12px}.meta{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:15px 0}.meta div{border:1px solid #a9ddc6;border-radius:8px;padding:9px}.meta b,.meta span{display:block}.meta b{font-size:9px;text-transform:uppercase;color:#718078;margin-bottom:4px}.meta span{font-size:12px}table{width:100%;border-collapse:collapse;font-size:11px}th{background:#0a8f5b;color:white;padding:9px 7px;text-align:left}td{height:35px;border:1px solid #9dd5bb;padding:7px}.empty td{height:38px}th:first-child,td:first-child{width:38px;text-align:center}th:last-child,td:last-child{width:150px}.foot{display:flex;justify-content:space-between;margin-top:13px;color:#718078;font-size:9px}.signatures{display:flex;gap:55px;margin-top:23px;font-size:10px}.signatures div{width:180px;text-align:center;border-top:1px solid #718078;padding-top:6px}</style></head><body><img class="pdf-watermark" src="${programIcon}" alt=""/><main class="pdf-content"><header class="head">${logo}<div><h1>${escapeHtml(clubName)}</h1><p>${pdfCopy.subtitle}</p></div><img class="program-icon" src="${programIcon}" alt="ConnectTrail simgesi"/></header><section class="meta"><div><b>${pdfCopy.event}</b><span>${escapeHtml(event.name)}</span></div><div><b>${pdfCopy.date}</b><span>${escapeHtml(pdfEventDate)} · ${escapeHtml(event.time)}</span></div><div><b>${pdfCopy.guides}</b><span>${escapeHtml(event.leadGuide||"Atanmadı")} / ${escapeHtml(event.sweepGuide||"Atanmadı")}</span></div><div><b>${pdfCopy.confirmed}</b><span>${confirmed.length} ${pdfCopy.people}</span></div></section><table><thead><tr><th>No</th><th>${pdfCopy.name}</th><th>${pdfCopy.phone}</th><th>${pdfCopy.identity}</th><th>${pdfCopy.signature}</th></tr></thead><tbody>${rows}${emptyRows}</tbody></table><div class="signatures"><div>${pdfCopy.leadSignature}</div><div>${pdfCopy.sweepSignature}</div></div><footer class="foot"><span>${pdfCopy.footer}</span><span>${pdfCopy.created}: ${new Intl.DateTimeFormat(pdfCopy.locale,{dateStyle:"long",timeStyle:"short"}).format(new Date())}</span></footer></main></body></html>`);
  };
  const approveResponse=(eventId:number,name:string)=>{
    const targetEvent=created.find(event=>event.id===eventId);
    if(!targetEvent)return;
    if(eventStaffRole(targetEvent,name)){notify("Rehber ve artçı katılımcı kontenjanından ayrı tutulur");return}
    const targetResponse=targetEvent.responses.find(response=>response.name===name);
    const sameResponse=(response:EventResponse)=>targetResponse?.userId?response.userId===targetResponse.userId:response.name===name;
    const currentApproved=approvedEventParticipants(targetEvent).length;
    const eventCapacity=Math.max(0,Number(targetEvent.capacity)||0);
    if(currentApproved>=eventCapacity){notify("Etkinlik kontenjanı dolu · Yeni katılımcı onaylanamaz");return}
    const nextApproved=currentApproved+1;
    const reachedCapacity=nextApproved===eventCapacity&&!targetEvent.capacityFullNotifiedAt;
    persist(created.map(event=>event.id===eventId?{
      ...event,
      capacityFullNotifiedAt:reachedCapacity?new Date().toISOString():event.capacityFullNotifiedAt,
      responses:event.responses.map(response=>sameResponse(response)?{...response,status:"joining" as const,approved:true}:response)
    }:event));
    void apiFetch("/api/events",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"approve",eventId,userId:targetResponse?.userId,name})}).catch(()=>notify("Onay kaydedilemedi · Bağlantınızı kontrol edip tekrar deneyin"));
    let announcements:Announcement[]=[];
    try{announcements=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]")}catch{}
    const approvalNotice:Announcement={id:Date.now(),title:"Katılımınız onaylandı",message:`${targetEvent.name} yürüyüşüne katılımınız onaylanmıştır. Etkinlik ayrıntılarını uygulamadan görebilirsiniz.`,sentAt:new Date().toISOString(),recipients:1,recipientName:name,eventId:targetEvent.id,eventName:targetEvent.name,kind:"approval"};
    if(reachedCapacity){
      const remainingRecipients=eventParticipantResponses(targetEvent).filter(response=>response.name!==name&&!response.approved).length;
      const capacityNotice:Announcement={id:Date.now()+1,title:"Etkinlik kontenjanı doldu",message:`${targetEvent.name} etkinliğimizin ${eventCapacity} kişilik kontenjanı dolmuştur. İlginiz için teşekkür ederiz.`,sentAt:new Date().toISOString(),recipients:remainingRecipients,eventId:targetEvent.id,eventName:targetEvent.name,kind:"capacity"};
      appStorage.setItem("patikayolcusu-announcements",JSON.stringify([capacityNotice,approvalNotice,...announcements]));
      window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
      const feedback=`${name} onaylandı · Uygulama içi bildirim hazırlandı. Kontenjan doldu; diğer ${remainingRecipients} kişiye bilgi verildi.`;
      notify(feedback);
      return;
    }
    appStorage.setItem("patikayolcusu-announcements",JSON.stringify([approvalNotice,...announcements]));
    window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
    const feedback=`${name} onaylandı · Katılımcının Bildirimler bölümüne mesaj eklendi · ${nextApproved}/${eventCapacity}`;
    notify(feedback);
  };
  const inviteThinkingParticipant=async(eventId:number,name:string)=>{
    const targetEvent=created.find(event=>event.id===eventId);
    const response=targetEvent?.responses.find(item=>item.name===name&&item.status==="thinking");
    if(!targetEvent||!response){notify("Katılımcı yanıtı bulunamadı · Listeyi yenileyin");return}
    if(!response.userId){notify("Katılımcı hesabı henüz eşitlenmedi · Biraz bekleyip tekrar deneyin");return}
    const key=String(eventId)+":"+response.userId;
    if(attendanceInvited[key]||attendanceInviteBusy===key)return;
    if(approvedEventParticipants(targetEvent).length>=Math.max(0,Number(targetEvent.capacity)||0)){notify("Kontenjan dolu · Katılım daveti gönderilemedi");return}
    setAttendanceInviteBusy(key);
    try{
      const resultResponse=await apiFetch("/api/club-data",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"attendance.invite",eventId,userId:response.userId})});
      const result=await resultResponse.json() as {notification?:Announcement;error?:string};
      if(!resultResponse.ok||!result.notification)throw new Error(result.error||"Katılım daveti gönderilemedi");
      setAttendanceInvited(current=>({...current,[key]:true}));
      notify(name+" için katılım daveti gönderildi");
    }catch(error){notify(error instanceof Error?error.message:"Katılım daveti gönderilemedi · Bağlantıyı kontrol edin")}
    finally{setAttendanceInviteBusy(null)}
  };
  const selectedResponseEvent=responseGroup?created.find(event=>event.id===responseGroup.eventId):null;
  const selectedResponses=selectedResponseEvent&&responseGroup?eventParticipantResponses(selectedResponseEvent).filter(response=>response.status===responseGroup.status):[];
  const openResponseGroup=(eventId:number,status:"joining"|"thinking")=>{setResponseGroup({eventId,status});void refreshManagerResponses().catch(error=>notify(error instanceof Error?error.message:"Katılım listesi yenilenemedi"))};
  const selectedEventHasSpace=Boolean(selectedResponseEvent&&approvedEventParticipants(selectedResponseEvent).length<Math.max(0,Number(selectedResponseEvent.capacity)||0));
  const isClubEvent=(event:ManagedEvent)=>Number.isSafeInteger(event.id)&&event.id>0&&event.point!=="Kişisel rota";
  const sortedCreated=sortClubEventsByDate(created.filter(event=>isClubEvent(event)&&event.published&&!event.cancelledAt&&!event.completedAt),now);
  const draftEvents=sortClubEventsByDate(created.filter(event=>isClubEvent(event)&&!event.published&&!event.cancelledAt&&!event.completedAt&&!event.archiveWorkingCopy&&!event.publishedAt),now);
  const liveArchive=sortClubEventsByDate([...created.filter(event=>isClubEvent(event)&&(Boolean(event.cancelledAt)||Boolean(event.completedAt)||Boolean(event.archiveWorkingCopy)||(!event.published&&Boolean(event.publishedAt)))),...archivedEvents],now).sort((a,b)=>{
    if(a.editedAt&&b.editedAt)return new Date(b.editedAt).getTime()-new Date(a.editedAt).getTime();
    if(a.editedAt)return -1;
    if(b.editedAt)return 1;
    return 0;
  });
  const normalizedArchiveSearch=archiveSearch.trim().toLocaleLowerCase("tr-TR");
  const filteredLiveArchive=normalizedArchiveSearch
    ?liveArchive.filter(event=>`${event.name} ${event.date} ${event.point}`.toLocaleLowerCase("tr-TR").includes(normalizedArchiveSearch))
    :liveArchive;
  const highlightedArchiveEventId=liveArchive.find(event=>event.archiveWorkingCopy&&event.editedAt)?.id;
  return <div className="page event-manager"><div className="title-row event-page-head"><div><p className="eyebrow">ETKİNLİK YÖNETİMİ</p><h1>{formOpen?(editingId?"Etkinliği düzenle":"Yeni yürüyüş oluştur"):"Etkinlikler"}</h1><p className="muted form-lead">{formOpen?(editingId?"Bilgileri güncelleyin ve kaydedin.":"Koordinat, rota, tarih ve buluşma bilgilerini tamamlayın."):"Oluşturduğunuz yürüyüşleri buradan düzenleyin ve yayınlayın."}</p></div>{!formOpen&&<div className="event-head-actions"><button className="event-archive-button" onClick={()=>setArchiveOpen(true)}>⌁ Etkinlik arşivi</button><button className="primary open-event-form" onClick={openCreateForm}>＋ Etkinlik oluştur</button></div>}</div>
    {formOpen&&<>{cloneSource&&<div className="archive-copy-notice"><b>Arşivden yeni taslak</b><span>{cloneSource.date} tarihli “{cloneSource.name}” etkinliğinden oluşturuluyor. Eski katılımcılar ve kişisel kayıtlar aktarılmadı.</span></div>}<section className="form-card event-form-panel"><div className="event-form-grid"><div className={`route-card ${file?"has-route":"empty-route"}`}><h3>Koordinat ve rota</h3><p className="muted">GPX rota dosyanızı yükleyin.</p><div className="route-input-row"><div className="route-upload-field"><span className="route-field-label">GPX rota dosyası</span><label className={`upload ${routeReading?"reading":""}`}><input type="file" disabled={routeReading} onChange={e=>loadGpx(e.target.files?.[0]||null)} /><span>{routeReading?"…":"⇧"}</span><strong>{routeReading?"GPX okunuyor":file||"Rota ekle"}</strong>{file&&routePoints.length>0&&<small>{`${routePoints.length} koordinat`}</small>}</label></div><label className="route-type-field">Parkur yönü<select value={routeType} onChange={e=>setRouteType(e.target.value as RouteType)}><option value="Tek yön">→ Tek yön</option><option value="Gidiş-dönüş">↔ Gidiş–dönüş</option></select></label></div>{file&&<><button className="view-route-btn" disabled={!routePoints.length} onClick={()=>setRoutePreview({name:name||"Yeni yürüyüş rotası",file,points:routePoints,distanceKm:routeDistanceKm})}>⌖ Gerçek haritada gör</button></>}</div>
      <div className="fields details-card"><h3>Etkinlik bilgileri</h3><label>Etkinlik adı<input value={name} onChange={e=>setName(e.target.value)} /></label><div className="event-schedule-row"><label className="event-date-field">Tarih<input type="date" value={date} onChange={e=>setDate(e.target.value)} /></label><label className="event-capacity-field">Kontenjan<input type="text" inputMode="numeric" pattern="[0-9]*" value={capacity} onChange={e=>setCapacity(e.target.value.replace(/\D/g,""))} /></label><label className="duration-time-field">Yürüyüş süresi<input type="text" inputMode="numeric" maxLength={5} placeholder="00:00" aria-label="Yürüyüş süresi, saat ve dakika" value={durationText} onChange={e=>{let value=e.target.value.replace(/[^0-9:]/g,"");if(!value.includes(":")&&value.length>2)value=`${value.slice(0,2)}:${value.slice(2)}`;setDurationText(value.slice(0,5))}} onBlur={()=>{const total=enteredDurationMinutes();if(Number.isFinite(total))setDurationFromMinutes(total)}}/></label></div><div className="event-fee-field"><label>Katılım ücreti (₺)<input type="number" min="0" step="1" value={feeAmount} placeholder="Tutar girin" onChange={e=>setFeeAmount(e.target.value)} /></label></div><div className="meeting-fields compact-row"><label>Buluşma noktası<input value={meetingPoint} onChange={e=>setMeetingPoint(e.target.value)} /></label><label>Buluşma saati<input type="time" value={meetingTime} onChange={e=>setMeetingTime(e.target.value)} /></label></div><div className="guide-fields"><p className="guide-title">Rehber görevlendirmesi</p><div className="two compact-row"><label>Ana rehber<select value={leadGuide} onChange={e=>setLeadGuide(e.target.value)}>{clubGuides.map(guide=><option key={guide.userId||guide.name} value={guide.name} disabled={guide.name===sweepGuide}>{guide.name}</option>)}</select></label><label>Artçı<select value={sweepGuide} onChange={e=>setSweepGuide(e.target.value)}><option value="">Artçı seçin</option>{clubGuides.map(guide=><option key={guide.userId||guide.name} value={guide.name} disabled={guide.name===leadGuide}>{guide.name}</option>)}</select></label></div></div><div className="event-photos-in-form"><strong>Etkinlik fotoğrafları</strong><small>Fotoğraf seçme, önizleme ve kapak ayarları bu pencerenin içinde açılır.</small>{!photoManagerEventId&&<button type="button" onClick={openPhotosInForm}>＋ Fotoğraf seç ve kapak yap</button>}{photoManagerEventId&&created.find(event=>event.id===photoManagerEventId)&&<EventPhotoManager embedded event={created.find(event=>event.id===photoManagerEventId)!} notify={notify} onClose={()=>setPhotoManagerEventId(null)} onChange={saveEventPhotos}/>}</div></div></div></section>
    <div className="form-actions"><button className="primary create-event-btn" onClick={saveEvent}>{editingId?(publishAfterEdit?"✓ Değişiklikleri kaydet ve yayınla":"✓ Değişiklikleri kaydet"):"＋ Etkinliği oluştur"}</button><button className="cancel-edit" onClick={cancelEventForm}>Vazgeç</button></div></>}
    <section className="created-events">
      <div className="created-head"><div><p className="eyebrow">YAYINDAKİ ETKİNLİKLER</p><small>Katılımcıların görebildiği etkinlikler tarih sırasıyla listelenir.</small></div></div>
      <div className="created-list">{sortedCreated.length===0?<div className="published-events-empty"><b>Şu anda yayında etkinlik yok.</b><span>Yeni oluşturduğunuz taslakları aşağıdan düzenleyip yayınlayabilirsiniz.</span></div>:sortedCreated.map(event=>{
        const participantResponses=eventParticipantResponses(event);
        const selectedEvent=editingId===event.id?{...event,leadGuide,sweepGuide}:event;
        const coverPhoto=event.photos?.find(photo=>photo.id===event.coverPhotoId)||event.photos?.[0];
        const c={yes:participantResponses.filter(r=>r.status==="joining").length,approved:approvedEventParticipants(event).length,no:participantResponses.filter(r=>r.status==="not-joining").length,think:participantResponses.filter(r=>r.status==="thinking").length,wait:participantResponses.filter(r=>r.status==="pending").length};
        return <article className="created-event-card published-event-card" key={event.id} onClick={()=>openEventDetail(event)}>
          <div className="published-event-cover" aria-hidden="true">{event.routePoints&&event.routePoints.length>1?<div className="published-event-map"><RealRouteMap points={event.routePoints} interactive={false} showAttribution={false}/></div>:coverPhoto?<img src={coverPhoto.url} alt=""/>:<svg viewBox="0 0 720 180" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id={`event-landscape-${event.id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#bed8bd"/><stop offset="1" stopColor="#e7eddb"/></linearGradient></defs><rect width="720" height="180" fill={`url(#event-landscape-${event.id})`}/><path d="M0 117 110 34l94 74 109-88 106 91 101-72 100 85 100-66v122H0Z" fill="#86b99a"/><path d="m0 139 112-72 101 71 102-63 111 68 97-70 102 71 95-49v85H0Z" fill="#316d53"/><path d="M210 180c55-54 56-79 112-76 43 2 73-23 109-67" fill="none" stroke="#fff3d9" strokeWidth="8" strokeLinecap="round"/><circle cx="322" cy="105" r="8" fill="#e8753c" stroke="#fff" strokeWidth="4"/><g fill="#386e52"><path d="m35 102 22-52 22 52H65v16H51v-16ZM656 106l20-48 21 48h-13v17h-14v-17Z"/></g></svg>}<span>{event.routePoints&&event.routePoints.length>1?"ROTA HARİTASI":"DOĞADA BİRLİKTE"}</span></div>
          <div className="event-card-main"><div className="created-date"><strong>{event.date.split(" ")[0]}</strong><span>{event.date.split(" ")[1]}</span></div><button className="created-info"><h3>{event.name}</h3><p>⌖ {event.point} · {event.time}</p><small>{c.approved} katılımcı + {eventStaffCount(selectedEvent)} görevli · {event.routeType||"Tek yön"} · {formatEventDuration(event.durationMinutes||0)}</small>{event.clonedFrom&&<small className="cloned-from">↻ {event.clonedFrom} etkinliğinden oluşturuldu</small>}<span className="event-guides"><b>Rehber: {selectedEvent.leadGuide||currentProfileName()}</b><b>Artçı: {selectedEvent.sweepGuide||"Atanmadı"}</b></span></button><span className="event-state published">Yayında</span><button className="expand-event" aria-label="Etkinlik ayrıntısını aç">›</button></div>
          <div className="event-response-actions"><button onClick={e=>{e.stopPropagation();openResponseGroup(event.id,"joining")}}>Katılanlar <b>{c.yes}</b></button><button onClick={e=>{e.stopPropagation();openResponseGroup(event.id,"thinking")}}>Düşünenler <b>{c.think}</b></button></div>
          <div className="event-panel-actions"><button type="button" className="pdf-list-btn" aria-label="Logolu Katılımcı Listesi PDF" onClick={e=>{e.stopPropagation();createParticipantPdf(selectedEvent)}}>▤ Logolu Katılımcı Listesi PDF</button><small>{c.approved} katılımcı</small></div>
          <button type="button" className="weather-cancel-btn event-cancel-open" onClick={e=>{e.stopPropagation();setCancelEvent(event);setCancelReasonType("weather");setCancelReasonDetail("")}}>Hava koşulları nedeniyle iptal et</button>
          {cancelEvent?.id===event.id&&<section className="compact-danger-zone cancel-open event-cancel-inline" onClick={e=>e.stopPropagation()} aria-label={`${event.name} iptal seçenekleri`}><strong>Etkinliği iptal et</strong><small>İptal nedeni seçin. Katılımcılara uygulama bildirimi gönderilecektir.</small><div className="cancel-reason-form"><fieldset><legend>İptal nedeni</legend><div className="cancel-reason-options"><button type="button" className={cancelReasonType==="weather"?"selected":""} disabled={cancelPending} onClick={()=>setCancelReasonType("weather")}>Hava koşulları</button><button type="button" className={cancelReasonType==="other"?"selected":""} disabled={cancelPending} onClick={()=>setCancelReasonType("other")}>Diğer neden</button></div></fieldset>{cancelReasonType==="other"&&<label className="event-cancel-detail">İptal açıklaması<textarea value={cancelReasonDetail} onChange={e=>setCancelReasonDetail(e.target.value)} placeholder="İptal nedenini yazın" maxLength={240} disabled={cancelPending}/></label>}</div><div className="cancel-reason-actions"><button type="button" disabled={cancelPending} onClick={()=>{setCancelEvent(null);setCancelReasonDetail("")}}>Vazgeç</button><button type="button" className="danger-btn" disabled={cancelPending||(cancelReasonType==="other"&&!cancelReasonDetail.trim())} onClick={()=>void confirmEventCancellation()}>{cancelPending?"İptal ediliyor…":"Etkinliği iptal et"}</button></div></section>}
        </article>
      })}</div>
      {draftEvents.length>0&&<section className="event-drafts" id="event-publish-flow"><div className="created-head draft-head"><div><p className="eyebrow">YENİ OLUŞTURULANLAR</p><h2>Taslak etkinlikler</h2><small>Henüz katılımcılara görünmez. Kontrol edip yayınlayabilirsiniz.</small></div></div><div className="created-list">{draftEvents.map(event=><article className="created-event-card draft-event-card" key={event.id}><div className="event-card-main"><div className="created-date"><strong>{event.date.split(" ")[0]}</strong><span>{event.date.split(" ")[1]}</span></div><button className="created-info" onClick={()=>editEvent(event)}><h3>{event.name}</h3><p>⌖ {event.point} · {event.time}</p><small>{event.capacity} katılımcı + {eventStaffCount(event)} görevli · {event.routeType||"Tek yön"} · {formatEventDuration(event.durationMinutes||0)}</small><span className="event-guides"><b>Rehber: {event.leadGuide||currentProfileName()}</b><b>Artçı: {event.sweepGuide||""}</b></span></button><span className="event-state draft">Taslak</span></div><div className="draft-event-actions"><button onClick={()=>editEvent(event)}>Düzenle</button><button className="primary" onClick={()=>publishEvent(event.id)}>Yayınla</button></div></article>)}</div></section>}
    </section>
    {routePreview&&<RoutePreview name={routePreview.name} file={routePreview.file} points={routePreview.points||[]} distanceKm={routePreview.distanceKm||0} onClose={()=>setRoutePreview(null)} />}
    {routeArchiveOpen&&<RouteArchive onClose={()=>setRouteArchiveOpen(false)} onUse={useArchivedRoute}/>} 
    {archiveOpen&&<div className="modal-back"><section className="event-archive-modal"><header><div><p className="eyebrow">GEÇMİŞ KAYITLAR</p><h2>Etkinlik Arşivi</h2><p>Tamamlanan etkinlikler, katılımcı listesi ve anonim değerlendirmeleriyle birlikte korunur.</p></div><button onClick={()=>{setArchiveOpen(false);setArchiveSearch("")}} aria-label="Etkinlik arşivini kapat">×</button></header><div className="event-archive-search"><span className="archive-search-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg></span><input value={archiveSearch} onChange={event=>setArchiveSearch(event.target.value)} placeholder="Etkinlik adı, tarih veya buluşma noktası ara" aria-label="Etkinlik arşivinde ara"/>{archiveSearch?<button type="button" className="archive-search-clear" onClick={()=>setArchiveSearch("")} aria-label="Aramayı temizle">×</button>:<span className="archive-search-filter" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><path d="M4 6h8M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="14.5" cy="6" r="2.2"/><circle cx="9" cy="12" r="2.2"/><circle cx="17" cy="18" r="2.2"/></svg></span>}</div><small className="event-archive-result">{archiveSearch?`${filteredLiveArchive.length} kayıt bulundu`:`${liveArchive.length} arşiv kaydı`}</small><div className="event-archive-list">{filteredLiveArchive.length===0?<div className="event-archive-empty"><span>⌕</span><b>Aramanızla eşleşen etkinlik bulunamadı</b><small>Etkinlik adını, tarihi veya buluşma noktasını değiştirerek yeniden deneyin.</small></div>:filteredLiveArchive.map(event=>{const storedEvent=created.some(item=>item.id===event.id);const isHighlighted=event.id===highlightedArchiveEventId;const archiveState=event.archiveWorkingCopy?"Düzenlenen kopya":event.cancelledAt?"İptal edildi":event.completedAt||new Date(`${event.rawDate}T${event.time||"00:00"}`).getTime()<now?"Tamamlandı":"Yayından kaldırıldı";const normalizedName=(event.name||"").toLocaleLowerCase("tr-TR").replace(/ yürüyüşü$/i,"");const eventReviews=archiveReviews.filter(review=>{const reviewName=(review.event||"").toLocaleLowerCase("tr-TR").replace(/ yürüyüşü$/i,"");return reviewName===normalizedName||reviewName.includes(normalizedName)||normalizedName.includes(reviewName)});const reviewOpen=archiveReviewEventId===event.id;const scoreKeys:(keyof Pick<ClubReview,"organization"|"guidance"|"safety"|"routeMatch"|"satisfaction">)[]=["organization","guidance","safety","routeMatch","satisfaction"];const overall=eventReviews.length?eventReviews.reduce((sum,review)=>sum+scoreKeys.reduce((score,key)=>score+review[key],0)/scoreKeys.length,0)/eventReviews.length:0;const participantCount=(Array.isArray(event.responses)?event.responses:[]).filter(response=>response.status==="joining"&&response.approved).length||Number(event.capacity)||0;const archivePhotos=eventArchivePhotos(event);const selectedArchivePhotoId=event.archiveCoverPhotoId||archivePhotoSelections[event.id]||event.coverPhotoId||archivePhotos[0]?.id;return <article className={`${isHighlighted?"recently-edited ":""}${reviewOpen?"reviews-open":""}`} key={event.id}><div>{archiveState!=="Tamamlandı"&&<span className={`archive-state ${event.cancelledAt?"cancelled":""}`}>{archiveState}</span>}{isHighlighted&&<span className="archive-edited-label">Son düzenlenen</span>}<strong>{event.name}</strong><small>{event.date} · {event.routeType} · {formatEventDuration(event.durationMinutes||0)}</small><span>⌖ {event.point}</span></div><ArchiveEventPhotoStrip eventName={event.name} photos={archivePhotos} selectedId={selectedArchivePhotoId} onSelect={photo=>chooseArchiveCover(event,photo)}/><div className="archive-card-actions">{event.archiveWorkingCopy&&<button className="archive-discard-copy" onClick={()=>setDiscardArchiveCopy(event)}>Vazgeç</button>}<button onClick={()=>storedEvent?editArchivedEvent(event):restoreArchiveRecord(event,false)}>Düzenle</button><button type="button" className="archive-performance-button" aria-expanded={reviewOpen} title={eventReviews.length?`${eventReviews.length}/${participantCount} oy kullandı`:"Henüz değerlendirme yok"} onClick={()=>setArchiveReviewEventId(reviewOpen?null:event.id)}>★ Performans{eventReviews.length?` · ${overall.toFixed(1)}`:""}</button>{event.archiveWorkingCopy&&<button className="primary" onClick={()=>publishEvent(event.id)}>Yayınla</button>}</div>{reviewOpen&&<ArchiveReviewSummary reviews={eventReviews} totalParticipants={participantCount}/>}</article>})}</div><div className="archive-privacy-note"><b>Değerlendirmeler anonim saklanır</b><span>Katılımcı isimleri gösterilmez. Her onaylı katılımcı, tamamlanan etkinliği yalnızca bir kez değerlendirebilir.</span></div></section></div>}
    {discardArchiveCopy&&<Modal title="Yayınlamaktan vazgeçilsin mi?" text={`“${discardArchiveCopy.name}” için hazırlanan düzenlenmiş kopya kaldırılacak. Eski etkinlik arşivde korunacak.`} confirm="Evet, vazgeç" danger cancelLabel="Düzenlemeye devam et" onCancel={()=>setDiscardArchiveCopy(null)} onConfirm={confirmDiscardArchiveCopy}/>}
    {publishConfirm&&<Modal title={archivePublishSourceId!==null?"Yeni kopya yayınlansın mı?":"Etkinlik yayınlansın mı?"} text={`“${publishConfirm.name}” · ${publishConfirm.date} · ${publishConfirm.time}\n${archivePublishSourceId!==null?"Arşivdeki eski kayıt değişmeden korunacak. Yeni etkinlik boş katılımcı listesiyle yayınlanacak.":`${publishConfirm.capacity} katılımcı + ${eventStaffCount(publishConfirm)} görevli. Ana rehber ve artçıya görev bildirimi gönderilecek.`}`} confirm={publishPending?"Üyelere gönderiliyor…":"Evet, yayınla ve bildirim gönder"} cancelLabel="Vazgeç" busy={publishPending} onCancel={()=>{setPublishConfirm(null);setArchivePublishSourceId(null)}} onConfirm={()=>void confirmPublishEvent()} />}
    {responseGroup&&selectedResponseEvent&&<div className="modal-back" onClick={()=>setResponseGroup(null)}><section className="modal response-manager-modal" onClick={e=>e.stopPropagation()}><div className="modal-icon">✓</div><p className="eyebrow">KATILIM YÖNETİMİ</p><h2>{responseGroup.status==="joining"?"Katılanlar":"Düşünenler"}</h2><p>{selectedResponseEvent.name}</p><div className="response-manager-list">{selectedResponses.length===0?<div className="response-empty">Bu durumda kimse bulunmuyor.</div>:selectedResponses.map(response=><article key={response.userId||response.name}><div><strong>{response.name}</strong><small>{responseGroup.status==="thinking"?"Düşünüyor":response.approved?"Kesin katılımcı":"Kulüp onayı bekliyor"}</small></div>{responseGroup.status==="thinking"?<button disabled={!selectedEventHasSpace||!response.userId||attendanceInviteBusy===String(selectedResponseEvent.id)+":"+response.userId||attendanceInvited[String(selectedResponseEvent.id)+":"+response.userId]} onClick={()=>void inviteThinkingParticipant(selectedResponseEvent.id,response.name)}>{!selectedEventHasSpace?"Kontenjan dolu":attendanceInvited[String(selectedResponseEvent.id)+":"+response.userId]?"Gönderildi":attendanceInviteBusy===String(selectedResponseEvent.id)+":"+response.userId?"Gönderiliyor…":"Katılım daveti gönder"}</button>:response.approved?<span>✓ Onaylı</span>:<button onClick={()=>approveResponse(selectedResponseEvent.id,response.name)}>Onayla</button>}</article>)}</div><button className="cancel" onClick={()=>setResponseGroup(null)}>Kapat</button></section></div>}
  </div>
}

async function compressEventPhoto(file:File):Promise<File>{
  const bitmap=await createImageBitmap(file);
  const scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  canvas.getContext("2d")?.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error("convert")),"image/jpeg",.72));
  return new File([blob],`${file.name.replace(/\.[^.]+$/,"")||"etkinlik"}.jpg`,{type:"image/jpeg"});
}

function EventPhotoManager({event,notify,onClose,onChange,embedded=false}:{event:ManagedEvent;notify:(s:string)=>void;onClose:()=>void;onChange:(eventId:number,photos:EventPhoto[],coverPhotoId?:string)=>void;embedded?:boolean}) {
  const photos=event.photos||[];
  const [uploading,setUploading]=useState(false);
  const upload=async(files:FileList|null)=>{if(!files?.length)return;const remaining=10-photos.length;if(remaining<=0){notify("Etkinlik için en fazla 10 tanıtım fotoğrafı eklenebilir");return}const selected=Array.from(files).slice(0,remaining);if(selected.some(file=>!file.type.startsWith("image/"))){notify("Lütfen yalnızca fotoğraf dosyası seçin");return}setUploading(true);try{const uploaded:EventPhoto[]=[];for(const original of selected){const file=await compressEventPhoto(original);const form=new FormData();form.append("file",file);form.append("eventId",String(event.id));const response=await apiFetch("/api/event-photos",{method:"POST",body:form});if(!response.ok){const detail=await response.json().catch(()=>null) as {error?:string}|null;throw new Error(detail?.error||`Yükleme hatası (${response.status})`)}uploaded.push(await response.json() as EventPhoto)}const next=[...photos,...uploaded];onChange(event.id,next,event.coverPhotoId||next[0]?.id);notify(`${uploaded.length} fotoğraf etkinliğe ve arşive kaydedildi`)}catch(error){notify(`Fotoğraf yüklenemedi · ${error instanceof Error?error.message:"Lütfen yeniden deneyin"}`)}finally{setUploading(false)}};
  const remove=async(photo:EventPhoto)=>{try{const response=await apiFetch("/api/event-photos",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({key:photo.key})});if(!response.ok)throw new Error("delete");const next=photos.filter(item=>item.id!==photo.id);onChange(event.id,next,event.coverPhotoId===photo.id?next[0]?.id:event.coverPhotoId);notify("Fotoğraf albümden kaldırıldı")}catch{notify("Fotoğraf kaldırılamadı")}};
  const move=(index:number,direction:-1|1)=>{const target=index+direction;if(target<0||target>=photos.length)return;const next=[...photos];[next[index],next[target]]=[next[target],next[index]];onChange(event.id,next,event.coverPhotoId)};
  const updateCaption=(id:string,caption:string)=>onChange(event.id,photos.map(photo=>photo.id===id?{...photo,caption}:photo),event.coverPhotoId);
  const content=<section className={`${embedded?"event-photo-manager embedded":"modal event-photo-manager"}`}><header><div><p className="eyebrow">ETKİNLİK FOTOĞRAF ALBÜMÜ</p><h2>{event.name}</h2><p>Kapak fotoğrafı katılımcı kartında ve etkinlik detayında görünür. Fotoğraflar etkinlikle birlikte arşivde korunur.</p></div><button type="button" onClick={onClose} aria-label="Fotoğraf albümünü kapat">×</button></header><label className={`event-photo-upload ${uploading?"disabled":""}`}><input type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={uploading||photos.length>=10} onChange={e=>upload(e.target.files)}/><span>＋</span><strong>{uploading?"Fotoğraflar yükleniyor…":"Fotoğraf ekle"}</strong><small>JPG, PNG veya WebP · En fazla 10 fotoğraf</small></label>{photos.length===0?<div className="photo-empty">Henüz fotoğraf eklenmedi. İlk fotoğraf otomatik olarak kapak seçilir.</div>:<><div className="photo-carousel-head"><small>Fotoğraf üzerinde sağa veya sola kaydırın</small><b>{photos.length} fotoğraf</b></div><div className="event-photo-grid">{photos.map((photo,index)=><article key={photo.id} className={event.coverPhotoId===photo.id?"cover":""}><img src={photo.url} alt={photo.caption||`${event.name} fotoğrafı ${index+1}`}/><span className="photo-slide-count">{index+1} / {photos.length}</span><button type="button" className="cover-select" onClick={()=>onChange(event.id,photos,photo.id)}>{event.coverPhotoId===photo.id?"★ Kapak fotoğrafı":"☆ Kapak yap"}</button><input value={photo.caption} maxLength={80} placeholder="Kısa açıklama (isteğe bağlı)" onChange={e=>updateCaption(photo.id,e.target.value)}/><div><button type="button" disabled={index===0} onClick={()=>move(index,-1)}>←</button><button type="button" disabled={index===photos.length-1} onClick={()=>move(index,1)}>→</button><button type="button" className="remove" onClick={()=>remove(photo)}>Sil</button></div></article>)}</div></>}<label className="photo-rights"><input type="checkbox" required defaultChecked/><span>Bu fotoğrafları yayımlama yetkimin ve gerekli katılımcı izinlerinin bulunduğunu onaylıyorum.</span></label><button type="button" className="primary" onClick={onClose}>Fotoğrafları tamamla</button></section>;
  return embedded?content:<div className="modal-wrap">{content}</div>
}

function ArchiveEventPhotoStrip({eventName,photos,selectedId,onSelect}:{eventName:string;photos:EventPhoto[];selectedId?:string;onSelect:(photo:EventPhoto)=>void}) {
  const carouselRef=useRef<HTMLDivElement|null>(null);
  const [activeIndex,setActiveIndex]=useState(()=>{const found=photos.findIndex(photo=>photo.id===selectedId);return found>=0?found:0;});
  useEffect(()=>{setActiveIndex(current=>Math.min(current,Math.max(0,photos.length-1)))},[photos.length]);
  const goToPhoto=(index:number)=>{const clamped=Math.max(0,Math.min(photos.length-1,index));const node=carouselRef.current;if(node)node.scrollTo({left:clamped*node.clientWidth,behavior:"smooth"});setActiveIndex(clamped);};
  const handleScroll=()=>{const node=carouselRef.current;if(!node||node.clientWidth<=0)return;const next=Math.max(0,Math.min(photos.length-1,Math.round(node.scrollLeft/node.clientWidth)));setActiveIndex(current=>current===next?current:next);};
  return <section className="archive-event-photo-album" aria-label={`${eventName} fotoğraf arşivi`}>
    <header><div><strong>Etkinlik fotoğraf arşivi</strong><small>Katılımcı ve rehberlerin yürüyüşte çektiği fotoğraflar</small></div>{photos.length>0&&<span>{photos.length} fotoğraf</span>}</header>
    {photos.length===0?<div className="archive-event-photo-empty">Henüz etkinlik fotoğrafı yok</div>:<>
      <small className="archive-event-photo-help">{photos.length>1?"Kaydırarak gezinin · Kapak için fotoğrafa dokunun":"Kapak için fotoğrafa dokunun"}</small>
      <div className="archive-photo-carousel" ref={carouselRef} onScroll={handleScroll}>
        {photos.map((photo,index)=>{const selected=photo.id===selectedId;return <button type="button" key={photo.id} className={`archive-photo-slide ${selected?"selected":""}`} onClick={()=>onSelect(photo)} aria-pressed={selected} aria-label={`${selected?"Kapak fotoğrafı":"Kapak yap"}: ${photo.caption||photo.name}`}>
          <img src={photo.url} alt={photo.caption||`${eventName} fotoğrafı ${index+1}`}/>
          <span className="archive-photo-caption">{selected?"✓ Kapak":photo.caption||photo.name}</span>
        </button>})}
      </div>
      {photos.length>1&&<div className="archive-photo-nav">
        <button type="button" onClick={()=>goToPhoto(activeIndex-1)} disabled={activeIndex<=0} aria-label="Önceki fotoğraf">‹</button>
        <span className="archive-photo-count">{activeIndex+1} / {photos.length}</span>
        <button type="button" onClick={()=>goToPhoto(activeIndex+1)} disabled={activeIndex>=photos.length-1} aria-label="Sonraki fotoğraf">›</button>
      </div>}
    </>}
  </section>
}
function osmWorldPoint(point:RoutePoint,zoom:number){const scale=256*2**zoom;const sin=Math.sin(Math.max(-85.0511,Math.min(85.0511,point.lat))*Math.PI/180);return {x:(point.lon+180)/360*scale,y:(.5-Math.log((1+sin)/(1-sin))/(4*Math.PI))*scale}}

function osmRoutePointFromWorld(x:number,y:number,zoom:number):RoutePoint{const scale=256*2**zoom;const lon=x/scale*360-180;const n=Math.PI-2*Math.PI*y/scale;return{lat:180/Math.PI*Math.atan(Math.sinh(n)),lon}}

type ReportArrow={x:number;y:number;ux:number;uy:number};
function routeReportArrows(projected:{x:number;y:number}[],breaks:boolean[],spacing=90):ReportArrow[]{
  const arrows:ReportArrow[]=[];
  let group:{x:number;y:number}[]=[];
  const addGroup=()=>{
    if(group.length<2)return;
    const lengths=group.slice(1).map((point,index)=>Math.hypot(point.x-group[index].x,point.y-group[index].y));
    const total=lengths.reduce((sum,value)=>sum+value,0);
    if(total<32)return;
    const count=Math.min(48,Math.max(1,Math.floor(total/spacing)));
    for(let number=1;number<=count;number++){
      const target=total*number/(count+1);
      let traveled=0;
      for(let index=0;index<lengths.length;index++){
        const length=lengths[index];
        if(length>0&&traveled+length>=target){const start=group[index],end=group[index+1],ratio=(target-traveled)/length;arrows.push({x:start.x+(end.x-start.x)*ratio,y:start.y+(end.y-start.y)*ratio,ux:(end.x-start.x)/length,uy:(end.y-start.y)/length});break}
        traveled+=length;
      }
    }
  };
  projected.forEach((point,index)=>{if(index&&breaks[index]){addGroup();group=[]}group.push(point)});
  addGroup();
  return arrows;
}
function reportArrowPolygon({x,y,ux,uy}:ReportArrow){return `${x+ux*4},${y+uy*4} ${x-ux*3-uy*2.5},${y-uy*3+ux*2.5} ${x-ux*3+uy*2.5},${y-uy*3-ux*2.5}`}

function routeStartDirectionsUrl(point:RoutePoint){return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${point.lat},${point.lon}`)}&travelmode=walking`}

function connectTrailTileFallback(zoom:number,x:number,y:number,layer:MapLayer|"map"){
  if(layer==="satellite")return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${y}/${x}`;
  if(layer==="terrain")return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${zoom}/${y}/${x}`;
  return `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`;
}

function mapMaxZoom(layer:MapLayer|"map"){
  return normalizeOfflineStyle(layer)==="terrain"?18:19;
}

type MapTileDisplay={kind:"single";src:string}|{kind:"quad";subZoom:number;subX:number;subY:number;layer:"map"|"satellite"|"terrain"};
type MapTileViewport={left:number;right:number;top:number;bottom:number};
function MapTileImage({zoom,x,y,layer,highDensity=false,style,viewport}:{zoom:number;x:number;y:number;layer:MapLayer|"map";highDensity?:boolean;style?:React.CSSProperties;viewport?:MapTileViewport}){
  const tilesVersion=useSyncExternalStore(subscribeOfflineTiles,getOfflineTilesVersion,()=>0);
  const [display,setDisplay]=useState<MapTileDisplay|null>(null);
  const [quadFailed,setQuadFailed]=useState(false);
  const fallbackStage=useRef(0);
  const normalizedLayer=normalizeOfflineStyle(layer);
  const left=typeof style?.left==="number"?style.left:0;
  const top=typeof style?.top==="number"?style.top:0;
  const baseVisible=!viewport||(left<viewport.right&&left+256>viewport.left&&top<viewport.bottom&&top+256>viewport.top);
  useEffect(()=>{
    if(!baseVisible)return;
    let cancelled=false;
    fallbackStage.current=0;
    setQuadFailed(false);
    resolveConnectTrailTileUrl(normalizedLayer,zoom,x,y,false).then(base=>{
      if(cancelled)return;
      const online=base.startsWith("/api/map-tile");
      // Yüksek yoğunluklu ekranlarda bir alt zoom'daki 4 kutucuk 2x netlik sağlar.
      // OSM tabanlı "map" katmanı z19'da, Esri tabanlı uydu/arazi katmanları daha yüksekte bu netliği sunar.
      const quadZoomLimit=normalizedLayer==="map"?19:20;
      if(online&&highDensity&&zoom<quadZoomLimit){
        setDisplay({kind:"quad",subZoom:zoom+1,subX:x*2,subY:y*2,layer:normalizedLayer});
        return;
      }
      setDisplay({kind:"single",src:online&&highDensity?offlineTileApiUrl(normalizedLayer,zoom,x,y,true):base});
    }).catch(()=>{if(!cancelled)setDisplay({kind:"single",src:offlineTileApiUrl(normalizedLayer,zoom,x,y,highDensity)})});
    return ()=>{cancelled=true};
  },[normalizedLayer,zoom,x,y,highDensity,tilesVersion,baseVisible]);
  if(!baseVisible)return null;
  const singleSrc=display?.kind==="single"?display.src:display?.kind==="quad"&&quadFailed?offlineTileApiUrl(normalizedLayer,zoom,x,y,false):null;
  const handleTileError=()=>{
    if(fallbackStage.current===0&&singleSrc&&(singleSrc.startsWith("http://127.0.0.1:")||singleSrc.startsWith("blob:"))){
      fallbackStage.current=1;
      setDisplay({kind:"single",src:offlineTileApiUrl(normalizedLayer,zoom,x,y,highDensity)});
      return;
    }
    if(fallbackStage.current<=1){
      fallbackStage.current=2;
      setDisplay({kind:"single",src:connectTrailTileFallback(zoom,x,y,layer)});
    }
  };
  if(display?.kind==="quad"&&!quadFailed){
    const quadrants:React.ReactNode[]=[];
    for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
      const quadLeft=left+dx*128,quadTop=top+dy*128;
      if(viewport&&(quadLeft>=viewport.right||quadLeft+128<=viewport.left||quadTop>=viewport.bottom||quadTop+128<=viewport.top))continue;
      const src=offlineTileApiUrl(display.layer,display.subZoom,display.subX+dx,display.subY+dy,false);
      quadrants.push(<img key={`quad-${dx}-${dy}`} src={src} style={{...style,left:quadLeft,top:quadTop,width:128,height:128}} alt="" draggable={false} loading="lazy" decoding="async" onError={()=>setQuadFailed(true)}/>);
    }
    return <>{quadrants}</>;
  }
  return <img src={singleSrc??undefined} style={style} alt="" draggable={false} loading="lazy" decoding="async" onError={handleTileError}/>;
}

function routeDirectionMarkersEvery300Meters(route:RoutePoint[]){const markers:{point:RoutePoint;bearing:number}[]=[];let carried=0;for(let index=1;index<route.length;index++){const start=route[index-1],end=route[index],segment=personalRoutePointDistanceMeters(start,end);if(segment<=0)continue;let next=300-carried;while(next<=segment){const ratio=next/segment;markers.push({point:{lat:start.lat+(end.lat-start.lat)*ratio,lon:start.lon+(end.lon-start.lon)*ratio},bearing:personalRouteBearing(start,end)});next+=300}carried=(carried+segment)%300}return markers}

function useControlledMapHeading(rawHeading:number|null,active:boolean){
  const [heading,setHeading]=useState<number|null>(null);
  const current=useRef<number|null>(null);
  const target=useRef<number|null>(null);
  useEffect(()=>{
    if(!active){current.current=null;target.current=null;setHeading(null);return}
    if(rawHeading===null||!Number.isFinite(rawHeading))return;
    const normalized=((rawHeading%360)+360)%360;
    if(current.current===null){current.current=normalized;target.current=normalized;setHeading(normalized);return}
    const delta=((normalized-current.current+540)%360)-180;
    if(Math.abs(delta)>=4)target.current=current.current+delta;
  },[rawHeading,active]);
  useEffect(()=>{
    if(!active)return;
    const timer=window.setInterval(()=>{
      if(current.current===null||target.current===null)return;
      const delta=target.current-current.current;
      if(Math.abs(delta)<.5)return;
      const step=Math.sign(delta)*Math.min(Math.abs(delta)*.24,8);
      current.current+=step;
      setHeading(current.current);
    },60);
    return()=>window.clearInterval(timer);
  },[active]);
  return heading;
}

function DirectionalProfilePin({position,heading,photo,name,onClick,other=false}:{position:{left:number;top:number};heading:number;photo:string;name:string;onClick?:()=>void;other?:boolean}){
  const content=<span className="directional-profile-pin-rotor" style={{transform:`rotate(${heading}deg)`}}><span className="directional-profile-pin-pointer"/><span className="directional-profile-pin-body"><span className="directional-profile-pin-photo" style={{transform:`rotate(${-heading}deg)`}}>{photo?<img src={photo} alt=""/>:<span>{name.split(" ").filter(Boolean).map(part=>part[0]).join("").slice(0,2).toLocaleUpperCase("tr-TR")||"●"}</span>}</span></span></span>;
  return onClick?<button type="button" className={`directional-profile-pin ${other?"other":"self"}`} style={position} aria-label={`${name} · ${other?"Canlı konum":"Konumum"}`} onClick={onClick}>{content}</button>:<span className="directional-profile-pin self" style={position} aria-label={`${name} · Konumum`} role="img">{content}</span>;
}

function RoutePlannerMap({controlPoints,routePoints,onChange,language,notify,tracking=false,trackingActivity="walk",followPoint=null,readOnly=false,showViewMode=true,reportView=false,navigationActive=false,navigationHeading=null,navigationBearing=null}:{controlPoints:RoutePoint[];routePoints:RoutePoint[];onChange:(points:RoutePoint[])=>void;language:Language;notify:(message:string)=>void;tracking?:boolean;trackingActivity?:PersonalRouteActivity;followPoint?:RoutePoint|null;readOnly?:boolean;showViewMode?:boolean;reportView?:boolean;navigationActive?:boolean;navigationHeading?:number|null;navigationBearing?:number|null}){
  const mapRef=useRef<HTMLDivElement>(null);
  const dragRef=useRef<{x:number;y:number;world:{x:number;y:number};moved:boolean}|null>(null);
  const pointersRef=useRef(new Map<number,{x:number;y:number}>());
  const pinchRef=useRef<{distance:number;zoom:number}|null>(null);
  const followingRef=useRef(false);
  const [size,setSize]=useState({width:700,height:330});
  const [center,setCenter]=useState<RoutePoint>({lat:41.0082,lon:28.9784});
  const [zoom,setZoom]=useState(11);
  const [layer,setLayer]=useState<"map"|"satellite"|"terrain">(()=>{try{const saved=appStorage.getItem("connecttrail-route-planner-layer");return saved==="map"||saved==="satellite"||saved==="terrain"?saved:"satellite"}catch{return "satellite"}});
  const [layerMenuOpen,setLayerMenuOpen]=useState(false);
  const [viewMode,setViewMode]=useState<MapViewMode>("2d");
  const [userLocation,setUserLocation]=useState<RoutePoint|null>(null);
  const userPhoto=useAccountPhoto();
  const [pinching,setPinching]=useState(false);
  const [highDensityTiles,setHighDensityTiles]=useState(false);
  const tr=language!=="en";
  const offlineDownload=useOfflineRouteSatelliteDownload({notify,language,name:tr?"Rota çevresi · Çevrimdışı uydu":"Route corridor · Offline satellite",onStart:()=>changeLayer("satellite")});
  useEffect(()=>{const saved=appStorage.getItem("connecttrail-route-map-view");if(saved==="2d"||saved==="3d")setViewMode(saved)},[]);
  useEffect(()=>{
    const syncOfflineLayer=()=>{if(typeof navigator!=="undefined"&&navigator.onLine===false&&hasOfflineSatelliteMap())setLayer("satellite")};
    syncOfflineLayer();window.addEventListener("offline",syncOfflineLayer);
    return()=>window.removeEventListener("offline",syncOfflineLayer);
  },[]);
  useEffect(()=>{setHighDensityTiles(window.devicePixelRatio>1.25)},[]);
  useEffect(()=>{if(!mapRef.current)return;const observer=new ResizeObserver(([entry])=>{if(entry.contentRect.width>0&&entry.contentRect.height>0)setSize({width:entry.contentRect.width,height:entry.contentRect.height})});observer.observe(mapRef.current);return()=>observer.disconnect()},[]);
  const followPointRef=useRef(followPoint);
  followPointRef.current=followPoint;
  useEffect(()=>{const point=followPointRef.current;if(!point){followingRef.current=false;return}setUserLocation(point);setCenter(point);if(!followingRef.current)setZoom(value=>Math.max(navigationActive?15:14,value));followingRef.current=true},[followPoint?.lat,followPoint?.lon,navigationActive]);
  useEffect(()=>{if(!readOnly||routePoints.length<2)return;const minLat=Math.min(...routePoints.map(point=>point.lat)),maxLat=Math.max(...routePoints.map(point=>point.lat)),minLon=Math.min(...routePoints.map(point=>point.lon)),maxLon=Math.max(...routePoints.map(point=>point.lon));const nextCenter={lat:(minLat+maxLat)/2,lon:(minLon+maxLon)/2};const pad=reportView?Math.min(54,size.width*.12):90;let nextZoom=3;for(let candidate=18;candidate>=3;candidate--){const northWest=osmWorldPoint({lat:maxLat,lon:minLon},candidate),southEast=osmWorldPoint({lat:minLat,lon:maxLon},candidate);if(Math.abs(southEast.x-northWest.x)<=Math.max(1,size.width-pad)&&Math.abs(southEast.y-northWest.y)<=Math.max(1,size.height-(reportView?Math.min(100,size.height*.12):90))){nextZoom=candidate;break}}setCenter(nextCenter);setZoom(nextZoom)},[readOnly,reportView,routePoints,size.width,size.height]);
  const tileZoom=Math.round(zoom),pinchScale=2**(zoom-tileZoom);
  const worldCenter=osmWorldPoint(center,tileZoom),tileSize=256,tileCount=2**tileZoom;
  const minTileX=Math.floor((worldCenter.x-size.width/(2*pinchScale))/tileSize)-1,maxTileX=Math.floor((worldCenter.x+size.width/(2*pinchScale))/tileSize)+1,minTileY=Math.floor((worldCenter.y-size.height/(2*pinchScale))/tileSize)-1,maxTileY=Math.floor((worldCenter.y+size.height/(2*pinchScale))/tileSize)+1;
  const tiles=[] as {x:number;y:number;left:number;top:number;key:string}[];for(let y=minTileY;y<=maxTileY;y++)for(let x=minTileX;x<=maxTileX;x++){if(y>=0&&y<tileCount){const wrapped=((x%tileCount)+tileCount)%tileCount;tiles.push({x:wrapped,y,left:x*tileSize-worldCenter.x+size.width/2,top:y*tileSize-worldCenter.y+size.height/2,key:`planner-${zoom}-${x}-${y}`})}}
  const project=(point:RoutePoint)=>{const world=osmWorldPoint(point,tileZoom);return{left:world.x-worldCenter.x+size.width/2,top:world.y-worldCenter.y+size.height/2}};
  const projectedPoints=routePoints.map(point=>{const value=project(point);return{x:value.left,y:value.top}});
  const projected=projectedPoints.map(point=>`${point.x},${point.y}`).join(" ");
  const reportArrows=reportView?routeReportArrows(projectedPoints,routePoints.map(point=>Boolean(point.breakBefore))):[];
  const controlledHeading=useControlledMapHeading(navigationHeading??navigationBearing,navigationActive);
  const navigationRotation=navigationActive?-(controlledHeading??navigationHeading??navigationBearing??0):0;
  const mapFollowingDirection=navigationActive;
  const planeScale=pinchScale*(mapFollowingDirection?1.18:1);
  const navigationPlaneTransform=mapFollowingDirection?(showViewMode&&viewMode==="3d"?`perspective(900px) rotateX(47deg) rotateZ(${navigationRotation}deg) scale(${planeScale}) translateY(4%)`:`rotate(${navigationRotation}deg) scale(${planeScale})`):showViewMode&&viewMode==="3d"?`perspective(900px) rotateX(47deg) scale(${pinchScale*1.24}) translateY(-3%)`:`scale(${pinchScale})`;
  const addAt=(clientX:number,clientY:number)=>{if(tracking||readOnly)return;const rect=mapRef.current?.getBoundingClientRect();if(!rect)return;const screenX=(clientX-rect.left-size.width/2)/planeScale,screenY=(clientY-rect.top-size.height/2)/planeScale,angle=-navigationRotation*Math.PI/180,worldX=screenX*Math.cos(angle)-screenY*Math.sin(angle),worldY=screenX*Math.sin(angle)+screenY*Math.cos(angle);const point=osmRoutePointFromWorld(worldCenter.x+worldX,worldCenter.y+worldY,tileZoom);onChange([...controlPoints,point])};
  const locate=()=>{if(!navigator.geolocation){notify(tr?"Konum hizmeti bu cihazda kullanılamıyor":"Location is unavailable on this device");return}navigator.geolocation.getCurrentPosition(position=>{const point={lat:position.coords.latitude,lon:position.coords.longitude};setUserLocation(point);setCenter(point);setZoom(15)},()=>notify(tr?"Konum alınamadı · Telefonun konum iznini kontrol edin":"Location could not be obtained · Check location permission"),{enableHighAccuracy:true,timeout:12000,maximumAge:10000})};
  const userScreenPosition=userLocation?(()=>{const point=project(userLocation),angle=navigationRotation*Math.PI/180,dx=point.left-size.width/2,dy=point.top-size.height/2;return {left:size.width/2+planeScale*(dx*Math.cos(angle)-dy*Math.sin(angle)),top:size.height/2+planeScale*(dx*Math.sin(angle)+dy*Math.cos(angle))}})():null;
  const pointerDistance=()=>{const [first,second]=[...pointersRef.current.values()];return first&&second?Math.hypot(first.x-second.x,first.y-second.y):0};
  const onPlannerPointerDown=(event:React.PointerEvent<HTMLDivElement>)=>{if((event.target as HTMLElement).closest("button,a"))return;event.currentTarget.setPointerCapture(event.pointerId);pointersRef.current.set(event.pointerId,{x:event.clientX,y:event.clientY});if(pointersRef.current.size===2){pinchRef.current={distance:Math.max(1,pointerDistance()),zoom};setPinching(true);dragRef.current=null}else if(pointersRef.current.size===1){dragRef.current={x:event.clientX,y:event.clientY,world:osmWorldPoint(center,tileZoom),moved:false}}};
  const onPlannerPointerMove=(event:React.PointerEvent<HTMLDivElement>)=>{if(!pointersRef.current.has(event.pointerId))return;pointersRef.current.set(event.pointerId,{x:event.clientX,y:event.clientY});if(pointersRef.current.size>=2){const pinch=pinchRef.current;if(pinch){const next=pinch.zoom+Math.log2(Math.max(1,pointerDistance())/pinch.distance);setZoom(Math.max(3,Math.min(mapMaxZoom(layer),next)))}return}const drag=dragRef.current;if(!drag)return;const screenDx=event.clientX-drag.x,screenDy=event.clientY-drag.y;if(!drag.moved){if(Math.hypot(screenDx,screenDy)<=(event.pointerType==="mouse"?6:12))return;drag.moved=true}const dx=screenDx/planeScale,dy=screenDy/planeScale;const angle=-navigationRotation*Math.PI/180,worldX=dx*Math.cos(angle)-dy*Math.sin(angle),worldY=dx*Math.sin(angle)+dy*Math.cos(angle);setCenter(osmRoutePointFromWorld(drag.world.x-worldX,drag.world.y-worldY,tileZoom))};
  const onPlannerPointerEnd=(event:React.PointerEvent<HTMLDivElement>,cancelled=false)=>{const wasPinching=Boolean(pinchRef.current)||pointersRef.current.size>1;pointersRef.current.delete(event.pointerId);if(wasPinching){dragRef.current=null;if(pointersRef.current.size<2){pinchRef.current=null;setPinching(false)}return}const drag=dragRef.current;dragRef.current=null;if(!cancelled&&drag&&!drag.moved)addAt(event.clientX,event.clientY)};
  const attribution="© Esri · © OpenStreetMap · Mapbox";
  const changeLayer=(next:"map"|"satellite"|"terrain")=>{setLayer(next);setLayerMenuOpen(false);try{appStorage.setItem("connecttrail-route-planner-layer",next)}catch{}if(zoom>mapMaxZoom(next))setZoom(mapMaxZoom(next))};
  const changeViewMode=(next:MapViewMode)=>{setViewMode(next);appStorage.setItem("connecttrail-route-map-view",next)};
  return <div className={`route-planner-map layer-${layer} view-${viewMode} ${readOnly?"read-only":""} ${mapFollowingDirection?"navigation-active":""} ${pinching?"pinching":""}`} ref={mapRef} onPointerDown={onPlannerPointerDown} onPointerMove={onPlannerPointerMove} onPointerUp={event=>onPlannerPointerEnd(event)} onPointerCancel={event=>onPlannerPointerEnd(event,true)}>
    <div className="route-map-plane" aria-hidden="true" style={{transform:navigationPlaneTransform}}>
      {tiles.map(tile=><MapTileImage key={`${tile.key}-${layer}`} zoom={tileZoom} x={tile.x} y={tile.y} layer={layer} highDensity={highDensityTiles} style={{left:tile.left,top:tile.top}} viewport={pinchScale===1&&!navigationActive&&viewMode==="2d"?{left:0,top:0,right:size.width,bottom:size.height}:undefined}/>)}
      <svg><polyline className="osm-route-shadow" points={projected}/><polyline className="osm-route-line" points={projected}/>{reportArrows.map((arrow,index)=><polygon key={index} className="report-route-arrow" points={reportArrowPolygon(arrow)}/>)}</svg>
      {controlPoints.map((point,index)=>{const marker=project(point);const first=index===0,last=index===controlPoints.length-1;return <span key={`${point.lat}-${point.lon}-${index}`} className={`planner-marker ${first?"start":last?"finish":"via"}`} style={marker}>{first?"A":last?"B":index+1}</span>})}
    </div>
    {userScreenPosition&&(tracking?<DirectionalProfilePin position={userScreenPosition} heading={(controlledHeading??navigationHeading??navigationBearing??0)+navigationRotation} photo={userPhoto} name={tr?"Konumum":"My location"}/>:<span className="planner-user-location" style={userScreenPosition} aria-label={tr?"Konumum":"My location"}>{userPhoto?<img src={userPhoto} alt=""/>:<span aria-hidden="true">●</span>}</span>)}
    {controlPoints.length===0&&!tracking&&!readOnly&&<div className="planner-map-help"><strong>{tr?"Başlangıç için haritaya dokunun":"Tap the map to set the start"}</strong><small>{tr?"Sonraki dokunuşlar bitiş ve ara noktaları ekler":"Further taps add the finish and waypoints"}</small></div>}
    {tracking&&!followPoint&&<div className="planner-map-help gps"><strong>{trackingActivity==="bike"?(tr?"Bisiklet kaydına hazır":"Ready to record your ride"):trackingActivity==="run"?(tr?"Koşu kaydına hazır":"Ready to record your run"):(tr?"Yürüyüş kaydına hazır":"Ready to record your walk")}</strong><small>{tr?"Aşağıdaki Kaydı başlat düğmesine dokunun":"Tap Start recording below"}</small></div>}
    <div className={`planner-layer-picker text-layer-picker dropdown-layer-picker ${layerMenuOpen?"open":""}`} aria-label={tr?"Harita katmanları":"Map layers"}><button type="button" className="layer-menu-trigger" aria-expanded={layerMenuOpen} onClick={()=>setLayerMenuOpen(open=>!open)}>{layer==="satellite"?(tr?"Uydu":"Satellite"):layer==="terrain"?(tr?"Arazi":"Terrain"):(tr?"Harita":"Map")}</button>{layerMenuOpen&&<div className="layer-text-options" role="group"><button type="button" className={layer==="map"?"active":""} aria-pressed={layer==="map"} onClick={()=>changeLayer("map")}>{tr?"Harita":"Map"}</button><button type="button" className={layer==="satellite"?"active":""} aria-pressed={layer==="satellite"} onClick={()=>changeLayer("satellite")}>{tr?"Uydu":"Satellite"}</button><button type="button" className={layer==="terrain"?"active":""} aria-pressed={layer==="terrain"} onClick={()=>changeLayer("terrain")}>{tr?"Arazi":"Terrain"}</button><button type="button" className="offline-layer-option" onClick={()=>{setLayerMenuOpen(false);void offlineDownload.start(routePoints.length>1?routePoints:[])}}>{offlineDownload.progress?(tr?"İndiriliyor…":"Downloading…"):(tr?"Çevrimdışı":"Offline")}</button></div>}</div>
    {showViewMode&&<div className="planner-view-picker" role="group" aria-label={tr?"Harita görünümü":"Map view"}><button type="button" className={viewMode==="2d"?"active":""} aria-pressed={viewMode==="2d"} onClick={()=>changeViewMode("2d")}>2D</button><button type="button" className={viewMode==="3d"?"active":""} aria-pressed={viewMode==="3d"} onClick={()=>changeViewMode("3d")}>3D</button></div>}
    <div className="planner-map-controls"><button type="button" onClick={()=>setZoom(value=>Math.min(mapMaxZoom(layer),value+1))} aria-label={tr?"Yakınlaştır":"Zoom in"}>＋</button><button type="button" onClick={()=>setZoom(value=>Math.max(3,value-1))} aria-label={tr?"Uzaklaştır":"Zoom out"}>−</button></div>
    <div className="planner-map-secondary-controls"><button type="button" onClick={locate} aria-label={tr?"Konumuma git":"Go to my location"}>◎</button></div>
    {!tracking&&!readOnly&&<div className="planner-map-actions planner-undo-only"><button type="button" className="planner-undo-button" disabled={!controlPoints.length} onClick={()=>onChange(controlPoints.slice(0,-1))} aria-label={tr?"Son işlemi geri al":"Undo last point"} title={tr?"Geri al":"Undo"}>↶</button></div>}
    <a href={layer==="satellite"?"https://www.esri.com/":"https://www.openstreetmap.org/copyright"} target="_blank" rel="noreferrer">{attribution}</a>
    <a className="terrain-data-credit" href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">İrtifa: Mapzen Terrain Tiles · kaynaklar</a>
    <OfflineRouteProgressBadge progress={offlineDownload.progress} language={language} onCancel={offlineDownload.cancel}/>
  </div>
}

function RealRouteMap({points,interactive=true,layer="standard",navigationActive=false,followPoint=null,navigationHeading=null,navigationBearing=null,showRoute=true,showFinishMarker=true,showAttribution=true,reportFit=false,zoomMultiplier=1,onZoomMultiplierChange,panEnabled=false,recenterToken=0,walkedPoints=[],selfMarker,walkers=[],walkerAvatars={},onSelectWalker}:{points:RoutePoint[];interactive?:boolean;layer?:MapLayer;navigationActive?:boolean;followPoint?:RoutePoint|null;navigationHeading?:number|null;navigationBearing?:number|null;showRoute?:boolean;showFinishMarker?:boolean;showAttribution?:boolean;reportFit?:boolean;zoomMultiplier?:number;onZoomMultiplierChange?:(value:number)=>void;panEnabled?:boolean;recenterToken?:number;walkedPoints?:RoutePoint[];selfMarker?:{name:string;photo:string;onClick:()=>void};walkers?:LiveWalker[];walkerAvatars?:Record<string,string>;onSelectWalker?:(walker:LiveWalker)=>void;leadGuideUserId?:string;leadGuideName?:string;sweepGuideUserId?:string;sweepGuideName?:string}){
  const mapRef=useRef<HTMLDivElement>(null);
  const dragRef=useRef<{pointerId:number;x:number;y:number;world:{x:number;y:number}}|null>(null);
  const pointersRef=useRef(new Map<number,{x:number;y:number}>());
  const pinchRef=useRef<{distance:number;zoom:number}|null>(null);
  const [panCenter,setPanCenter]=useState<RoutePoint|null>(null);
  const [size,setSize]=useState({width:700,height:390});
  const [highDensity,setHighDensity]=useState(false);
  const bounds=useMemo(()=>{if(navigationActive&&!reportFit){const point=points[0]||{lat:0,lon:0};return{minLat:point.lat,maxLat:point.lat,minLon:point.lon,maxLon:point.lon}}return{minLat:Math.min(...points.map(p=>p.lat)),maxLat:Math.max(...points.map(p=>p.lat)),minLon:Math.min(...points.map(p=>p.lon)),maxLon:Math.max(...points.map(p=>p.lon))}},[points,navigationActive,reportFit]);
  const routeCenter={lat:(bounds.minLat+bounds.maxLat)/2,lon:(bounds.minLon+bounds.maxLon)/2};
  const center=panCenter||(navigationActive?(followPoint||points[0]):routeCenter);
  const fitZoom=useMemo(()=>{if(navigationActive)return 15;if(!showRoute)return 15;const availableWidth=Math.max(1,size.width-(reportFit?32:Math.min(120,size.width*.22))),availableHeight=Math.max(1,size.height-(reportFit?80:Math.min(180,size.height*.2)));for(let z=18;z>=3;z--){const a=osmWorldPoint({lat:bounds.maxLat,lon:bounds.minLon},z),b=osmWorldPoint({lat:bounds.minLat,lon:bounds.maxLon},z);if(Math.abs(b.x-a.x)<=availableWidth&&Math.abs(b.y-a.y)<=availableHeight)return z}return 3},[navigationActive,showRoute,size.width,size.height,reportFit,bounds]);
  const [zoomOffset,setZoomOffset]=useState(0);
  const baseZoom=navigationActive?16:Math.max(3,Math.min(mapMaxZoom(layer),fitZoom+zoomOffset));
  const zoomStep=panEnabled?Math.round(Math.log2(zoomMultiplier)):0;
  const zoom=Math.min(mapMaxZoom(layer),baseZoom+zoomStep);
  const mapScale=panEnabled?(navigationActive?1.05:1)*zoomMultiplier/2**(zoom-baseZoom):navigationActive?1.05:1;
  const fitScale=reportFit&&showRoute&&points.length>1?(()=>{const a=osmWorldPoint({lat:bounds.maxLat,lon:bounds.minLon},zoom),b=osmWorldPoint({lat:bounds.minLat,lon:bounds.maxLon},zoom);return Math.max(1,Math.min(2.5,(size.width-32)/Math.max(1,Math.abs(b.x-a.x)),(size.height-80)/Math.max(1,Math.abs(b.y-a.y))))})():1;
  useEffect(()=>{
    if(!mapRef.current)return;
    const measure=()=>{const rect=mapRef.current?.getBoundingClientRect();if(rect&&rect.width>0&&rect.height>0)setSize({width:rect.width,height:rect.height})};
    const resume=()=>{if(document.visibilityState!=="hidden"){requestAnimationFrame(measure);window.setTimeout(measure,250)}};
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(resume):null;observer?.observe(mapRef.current);
    window.addEventListener("pageshow",resume);window.addEventListener("focus",resume);
    document.addEventListener("visibilitychange",resume);measure();
    return()=>{observer?.disconnect();window.removeEventListener("pageshow",resume);window.removeEventListener("focus",resume);document.removeEventListener("visibilitychange",resume)};
  },[]);
  useEffect(()=>{setPanCenter(null)},[recenterToken]);
  useEffect(()=>{setHighDensity(window.devicePixelRatio>1.25)},[]);
  const worldCenter=osmWorldPoint(center,zoom);const tileSize=256;const halfWidth=size.width/(2*mapScale),halfHeight=size.height/(2*mapScale),tileRadius=navigationActive?Math.hypot(halfWidth,halfHeight):0;const minTileX=Math.floor((worldCenter.x-(tileRadius||halfWidth))/tileSize)-1,maxTileX=Math.floor((worldCenter.x+(tileRadius||halfWidth))/tileSize)+1,minTileY=Math.floor((worldCenter.y-(tileRadius||halfHeight))/tileSize)-1,maxTileY=Math.floor((worldCenter.y+(tileRadius||halfHeight))/tileSize)+1;const tileCount=2**zoom;
  const tiles=[] as {x:number;y:number;left:number;top:number;key:string}[];for(let y=minTileY;y<=maxTileY;y++)for(let x=minTileX;x<=maxTileX;x++){if(y>=0&&y<tileCount){const wrapped=((x%tileCount)+tileCount)%tileCount;tiles.push({x:wrapped,y,left:x*tileSize-worldCenter.x+size.width/2,top:y*tileSize-worldCenter.y+size.height/2,key:`${zoom}-${x}-${y}`})}}
  const projectSegments=useCallback((route:RoutePoint[])=>{const segments:string[][]=[[]];for(const point of route){if(point.breakBefore&&segments.at(-1)!.length)segments.push([]);const world=osmWorldPoint(point,zoom);segments.at(-1)!.push(`${world.x-worldCenter.x+size.width/2},${world.y-worldCenter.y+size.height/2}`)}return segments.filter(segment=>segment.length>1).map(segment=>segment.join(" "))},[zoom,worldCenter.x,worldCenter.y,size.width,size.height]);
  const projectedSegments=useMemo(()=>projectSegments(points),[points,projectSegments]),walkedProjectedSegments=useMemo(()=>projectSegments(walkedPoints),[walkedPoints,projectSegments]);
  const reportArrows=reportFit?routeReportArrows(points.map(point=>{const world=osmWorldPoint(point,zoom);return{x:world.x-worldCenter.x+size.width/2,y:world.y-worldCenter.y+size.height/2}}),points.map(point=>Boolean(point.breakBefore))):[];
  const marker=(point:RoutePoint)=>{const world=osmWorldPoint(point,zoom);return {left:world.x-worldCenter.x+size.width/2,top:world.y-worldCenter.y+size.height/2}};const start=marker(points[0]),finish=marker(points[points.length-1]);
  const controlledHeading=useControlledMapHeading(navigationHeading??navigationBearing,navigationActive);
  const navigationRotation=navigationActive?-(controlledHeading??navigationHeading??navigationBearing??0):0;
  const locationPosition=followPoint?marker(followPoint):null;
  const angle=navigationRotation*Math.PI/180;
  const screenPosition=(position:{left:number;top:number})=>({left:size.width/2+mapScale*((position.left-size.width/2)*Math.cos(angle)-(position.top-size.height/2)*Math.sin(angle)),top:size.height/2+mapScale*((position.left-size.width/2)*Math.sin(angle)+(position.top-size.height/2)*Math.cos(angle))});
  const locationStyle=locationPosition?{...screenPosition(locationPosition),transform:selfMarker?undefined:`translate(-50%,-50%) rotate(${-navigationRotation}deg)`}:undefined;
  const positionedWalkers=walkers.filter(walker=>!walker.self).map(walker=>({...walker,position:screenPosition(marker({lat:walker.lat,lon:walker.lon}))}));
  const displayedWalkers=liveWalkerDisplayPositions(positionedWalkers);
  const pointerDistance=()=>{const [first,second]=[...pointersRef.current.values()];return first&&second?Math.hypot(first.x-second.x,first.y-second.y):0};
  const onPanDown=(event:React.PointerEvent<HTMLDivElement>)=>{if(!panEnabled||event.target instanceof Element&&event.target.closest("a,button"))return;pointersRef.current.set(event.pointerId,{x:event.clientX,y:event.clientY});event.currentTarget.setPointerCapture(event.pointerId);if(pointersRef.current.size===2){pinchRef.current={distance:Math.max(1,pointerDistance()),zoom:zoomMultiplier};dragRef.current=null}else if(pointersRef.current.size===1){dragRef.current={pointerId:event.pointerId,x:event.clientX,y:event.clientY,world:osmWorldPoint(center,zoom)}}};
  const onPanMove=(event:React.PointerEvent<HTMLDivElement>)=>{if(!pointersRef.current.has(event.pointerId))return;pointersRef.current.set(event.pointerId,{x:event.clientX,y:event.clientY});if(pointersRef.current.size>=2){const pinch=pinchRef.current;if(pinch&&onZoomMultiplierChange)onZoomMultiplierChange(Math.min(2.5,Math.max(1,Math.round(pinch.zoom*pointerDistance()/pinch.distance*100)/100)));return}const drag=dragRef.current;if(!drag||drag.pointerId!==event.pointerId)return;const dx=(event.clientX-drag.x)/mapScale,dy=(event.clientY-drag.y)/mapScale;const worldDx=dx*Math.cos(angle)+dy*Math.sin(angle),worldDy=-dx*Math.sin(angle)+dy*Math.cos(angle);setPanCenter(osmRoutePointFromWorld(drag.world.x-worldDx,drag.world.y-worldDy,zoom))};
  const onPanEnd=(event:React.PointerEvent<HTMLDivElement>)=>{pointersRef.current.delete(event.pointerId);if(dragRef.current?.pointerId===event.pointerId)dragRef.current=null;if(pointersRef.current.size<2){pinchRef.current=null;dragRef.current=null}};
  const directionMarkers=routeDirectionMarkersEvery300Meters(points);
  const planeRotation=Math.abs(navigationActive?navigationRotation:0)*Math.PI/180,planeScale=navigationActive||panEnabled?mapScale:reportFit?fitScale:1;
  const viewHalfWidth=(size.width/2*Math.cos(planeRotation)+size.height/2*Math.sin(planeRotation))/Math.max(1e-6,planeScale);
  const viewHalfHeight=(size.width/2*Math.sin(planeRotation)+size.height/2*Math.cos(planeRotation))/Math.max(1e-6,planeScale);
  const mapViewport={left:size.width/2-viewHalfWidth,right:size.width/2+viewHalfWidth,top:size.height/2-viewHalfHeight,bottom:size.height/2+viewHalfHeight};
  const attribution="© Esri · © OpenStreetMap · Mapbox";
  return <div className={`real-route-map ${interactive?"interactive":"static"} live-layer-${layer} ${navigationActive?"navigation-active":""} ${panEnabled?"pan-enabled":""}`} ref={mapRef} onPointerDown={onPanDown} onPointerMove={onPanMove} onPointerUp={onPanEnd} onPointerCancel={onPanEnd}><div className="real-route-plane" style={navigationActive?{transform:`rotate(${navigationRotation}deg) scale(${mapScale})`}:panEnabled?{transform:`scale(${mapScale})`}:reportFit?{transform:`scale(${fitScale})`}:undefined}>{tiles.map(tile=><MapTileImage key={`${tile.key}-${layer}`} zoom={zoom} x={tile.x} y={tile.y} layer={layer} highDensity={highDensity} style={{left:tile.left,top:tile.top}} viewport={mapViewport}/>)}{showRoute&&<><svg>{projectedSegments.map((segment,index)=><Fragment key={index}><polyline className="osm-route-shadow" points={segment}/><polyline className="osm-route-line" points={segment}/></Fragment>)}{walkedProjectedSegments.map((segment,index)=><polyline key={`walked-${index}`} className="osm-walked-line" points={segment}/>)}{reportArrows.map((arrow,index)=><polygon key={`report-arrow-${index}`} className="report-route-arrow" points={reportArrowPolygon(arrow)}/>)}</svg><span className="osm-route-marker start" style={start}>●<small>Başlangıç</small></span>{showFinishMarker&&<span className="osm-route-marker finish" style={finish}>⌁<small>Bitiş</small></span>}</>}{navigationActive&&showRoute&&directionMarkers.map((item,index)=><span key={`live-direction-${index}`} className="live-route-direction-arrow" style={{...marker(item.point),transform:`translate(-50%,-50%) rotate(${item.bearing}deg)`}} aria-hidden="true"/>)}</div>{locationStyle&&(selfMarker?<DirectionalProfilePin position={locationStyle} heading={(controlledHeading??navigationHeading??navigationBearing??0)+navigationRotation} photo={selfMarker.photo} name={selfMarker.name} onClick={selfMarker.onClick}/>:<span className="live-navigation-location" style={locationStyle}>▲</span>)}{displayedWalkers.map(walker=><DirectionalProfilePin key={walker.userId} other position={walker.displayPosition} heading={(walker.heading??0)+navigationRotation} photo={walkerAvatars[walker.userId]||""} name={walker.name} onClick={()=>onSelectWalker?.(walker)}/>)}{interactive&&<div className="osm-map-controls"><button onClick={()=>setZoomOffset(value=>Math.min(4,value+1))} aria-label="Haritayı yakınlaştır">＋</button><button onClick={()=>setZoomOffset(value=>Math.max(-4,value-1))} aria-label="Haritayı uzaklaştır">−</button><button onClick={()=>setZoomOffset(0)} aria-label="Rotaya sığdır">⌖</button></div>}{showAttribution&&<a href="https://www.mapbox.com/" target="_blank" rel="noreferrer">{attribution}</a>}</div>
}

function RoutePreview({name,file,points,distanceKm,onClose}:{name:string;file:string;points:RoutePoint[];distanceKm:number;onClose:()=>void}) {
  return <div className="route-preview-back" role="dialog" aria-modal="true" aria-label={`${name} güzergâhı`} onClick={onClose}>
    <section className="route-preview" onClick={e=>e.stopPropagation()}>
      <div className="route-preview-head"><div><p className="eyebrow">GERÇEK HARİTA ÖN İZLEMESİ</p><h2>{name}</h2><small>{file} · {distanceKm.toLocaleString("tr-TR",{maximumFractionDigits:1})} km · {points.length} koordinat</small></div><button onClick={onClose} aria-label="Haritayı kapat">×</button></div>
      {points.length>1?<RealRouteMap points={points}/>:<div className="route-map-empty"><b>Bu rotanın koordinatları kayıtlı değil</b><small>GPX dosyasını yeniden yükleyerek gerçek haritada görüntüleyebilirsiniz.</small></div>}
      <button className="primary close-route" onClick={onClose}>Haritayı kapat</button>
    </section>
  </div>
}

function Applications({notify}:{notify:(s:string)=>void}) {
  const notifyRef=useRef(notify); notifyRef.current=notify;
  const [requests,setRequests]=useState<MemberRequest[]>(initialMemberRequests);
  const [membershipBusy,setMembershipBusy]=useState(false);
  const loadMemberRequests=async()=>{const response=await apiFetch("/api/club-memberships?scope=manager",{headers:clubAuthHeaders(),cache:"no-store"});const data=await response.json() as {requests?:MemberRequest[];error?:string};if(!response.ok)throw new Error(data.error||"Üyelik başvuruları alınamadı.");setRequests(Array.isArray(data.requests)?data.requests:[])};
  useEffect(()=>{sessionStorage.removeItem("patikayolcusu-applications-view");void loadMemberRequests().catch(error=>notifyRef.current(error instanceof Error?error.message:"Üyelik başvuruları yüklenemedi"))},[]);
  const decideRequest=async(request:MemberRequest,status:"approved"|"rejected")=>{if(!request.userId)return;setMembershipBusy(true);try{const response=await apiFetch("/api/club-memberships",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:"decide",userId:request.userId,status})});const data=await response.json() as {error?:string};if(!response.ok)throw new Error(data.error||"Karar kaydedilemedi.");await loadMemberRequests();notify(status==="approved"?`${request.name} kulüp üyeliğine onaylandı`:`${request.name} kulüp üyelik talebi reddedildi`)}catch(error){notify(error instanceof Error?error.message:"Karar kaydedilemedi")}finally{setMembershipBusy(false)}};
  const pendingRequests=requests.filter(item=>item.status==="pending");
  return <div className="page"><div className="title-row"><div><p className="eyebrow">KULÜP ÜYELİK BAŞVURULARI</p><h1>Onay bekleyen üyeler</h1><p className="muted">Bu kişiler bir yürüyüşe değil, kulübünüze üye olmak için başvurdu. Başvuruyu doğrudan onaylayabilir veya reddedebilirsiniz.</p></div><span className="capacity" key={`pending-capacity-${pendingRequests.length}`}>{pendingRequests.length} bekliyor</span></div>
  <div className="member-request-list">{pendingRequests.length===0?<div className="member-empty"><span>✓</span><h3>Bekleyen talep kalmadı</h3><p>Tüm kulüp üyelik başvuruları değerlendirildi.</p></div>:pendingRequests.map(request=><article key={request.id}><div className="member-avatar">{request.name.split(" ").map(x=>x[0]).join("")}</div><div className="member-info"><strong>{request.name}</strong><small>{request.email||request.phone} · {new Intl.DateTimeFormat("tr-TR",{dateStyle:"short"}).format(new Date(request.requestedAt))}</small><span>Kulüp üyelik başvurusu</span></div><div className="member-actions"><button className="reject" disabled={membershipBusy} onClick={()=>void decideRequest(request,"rejected")}>Reddet</button><button className="approve" disabled={membershipBusy} onClick={()=>void decideRequest(request,"approved")}>Üyeliği Onayla</button></div></article>)}</div>
  </div> }

function LiveMap({eventOverride,guideAssignment,active:activeProp,onGoHome,onStart,onStartSolo,onEnd,notify,language}:{eventOverride?:ManagedEvent|null;guideAssignment:"Ana Rehber"|"Artçı Rehber"|null;active:boolean;onGoHome:()=>void;onStart:()=>void;onStartSolo:()=>void;onEnd:()=>void;notify:(message:string)=>void;language:Language}) {
  const accountPhoto=useAccountPhoto();
  const [soloWalk,setSoloWalk]=useState(()=>typeof window!=="undefined"&&appStorage.getItem("connecttrail-solo-walk")==="true");
  const guideView=guideAssignment!==null&&!soloWalk;
  const participantOnly=!guideView;
  const canManageLive=guideAssignment==="Ana Rehber"&&!soloWalk;
  const notifyRef=useRef(notify); notifyRef.current=notify;
  const soloWalkRef=useRef(soloWalk); soloWalkRef.current=soloWalk;
  const playLiveNavigationAlertRef=useRef<()=>void>(()=>{});
  const canChangeOffRouteLimit=canManageLive;
  const [offRouteLimit,setOffRouteLimit]=useState<LiveInterval>(20);
  const [offRouteSettingsOpen,setOffRouteSettingsOpen]=useState(false);
  const [dataSendInterval,setDataSendInterval]=useState<LiveInterval>(5);
  const [liveSettingsLoaded,setLiveSettingsLoaded]=useState(false);
  const liveSettingsRef=useRef<LiveSettings>({offRouteLimit:20,dataSendInterval:5});
  const offRouteLimitRef=useRef<LiveInterval>(offRouteLimit);
  const liveSettingsLoadedRef=useRef(liveSettingsLoaded);
  offRouteLimitRef.current=offRouteLimit;
  liveSettingsLoadedRef.current=liveSettingsLoaded;
  const liveSettingsWriteRef=useRef<Promise<void>>(Promise.resolve());
  const liveSettingsPendingRef=useRef(0);
  const liveSettingsVersionRef=useRef(0);
  const liveSettingsDirtyRef=useRef(false);
  const liveSettingsEventRef=useRef<number|null>(null);
  const liveSettingsDirtyEventRef=useRef<number|null>(null);
  const [dataSendSettingsOpen,setDataSendSettingsOpen]=useState(false);
  const [participantPhoto,setParticipantPhoto]=useState("");
  const [participantName,setParticipantName]=useState(currentProfileName());
  const [avatarThumbnail,setAvatarThumbnail]=useState("");
  const avatarThumbnailReadyRef=useRef(false);
  const [liveWalkers,setLiveWalkers]=useState<LiveWalker[]>([]);
  const [sharedRoutePoints,setSharedRoutePoints]=useState<RoutePoint[]>([]);
  const lastRouteTrackSentAtRef=useRef(0);
  const [walkerAvatars,setWalkerAvatars]=useState<Record<string,string>>({});
  const walkerAvatarCacheRef=useRef<Record<string,{url:string;fetchedAt:number}>>({});
  const latestLocationRef=useRef<RoutePoint|null>(null);
  const avatarThumbnailRef=useRef("");
  const participantNameRef=useRef(participantName);
  const photoOwnerRole:RoutePhoto["ownerRole"]=soloWalk?"Katılımcı":guideAssignment||"Katılımcı";
  const photoOwnerId=`${participantName.trim().toLocaleLowerCase("tr-TR")}:${photoOwnerRole}`;
  const [mapLayer,setMapLayer]=useState<MapLayer>("satellite");
  const [liveLayerMenuOpen,setLiveLayerMenuOpen]=useState(false);
  const [routePhotos,setRoutePhotos]=useState<RoutePhoto[]>([]);
  const [routePhotosVisible,setRoutePhotosVisible]=useState(true);
  const [selectedRoutePhoto,setSelectedRoutePhoto]=useState<RoutePhoto|null>(null);
  const [photoSaving,setPhotoSaving]=useState(false);
  const [mapZoom,setMapZoom]=useState(1);
  const [mapRecenterToken,setMapRecenterToken]=useState(0);
  const [liveEvent,setLiveEvent]=useState<ManagedEvent|null>(null);
  const liveEventRef=useRef(liveEvent); liveEventRef.current=liveEvent;
  const eventRoutePhotos=routePhotos.filter(photo=>liveEvent?.id!==undefined&&(photo.eventId===liveEvent.id||(photo.eventId===undefined&&Boolean(liveEvent.name)&&photo.routeName===liveEvent.name)));
  const photosForMap=canManageLive?eventRoutePhotos:eventRoutePhotos.filter(photo=>photo.ownerId===photoOwnerId||(!photo.ownerId&&photo.guideName===participantName));
  const [selectedPerson,setSelectedPerson]=useState<{name:string;role:string;photo?:string}|null>(null);
  const [routeStartedAt,setRouteStartedAt]=useState(0);
  const [liveClock,setLiveClock]=useState(()=>Date.now());
  const [foregroundTick,setForegroundTick]=useState(0);
  const [liveStats,setLiveStats]=useState<LiveWalkStats|null>(null);
  const [generatedRoutePoints,setGeneratedRoutePoints]=useState<RoutePoint[]>([]);
  const liveStatsRenderedAtRef=useRef(0);
  const generatedRouteRenderedAtRef=useRef(0);
  const [storedWalkActive,setStoredWalkActive]=useState(false);
  const [liveNavigationPosition,setLiveNavigationPosition]=useState<RoutePoint|null>(null);
  const [currentMapPosition,setCurrentMapPosition]=useState<RoutePoint|null>(null);
  const [locationError,setLocationError]=useState(false);
  const [liveNavigationBearing,setLiveNavigationBearing]=useState<number|null>(null);
  const [liveNavigationHeading,setLiveNavigationHeading]=useState<number|null>(null);
  const [liveNavigationStatus,setLiveNavigationStatus]=useState<{kind:"start"|"ready"|"saving"|"warning"|"wrong";message:string}|null>(null);
  const [sosHolding,setSosHolding]=useState(false);
  const [sosSending,setSosSending]=useState(false);
  const [sosSent,setSosSent]=useState(false);
  const [safetyAlerts,setSafetyAlerts]=useState<LiveSafetyAlert[]>([]);
  const [acknowledgingAlertId,setAcknowledgingAlertId]=useState<string|null>(null);
  const sosHoldTimerRef=useRef<number|null>(null);
  const offRouteReportAtRef=useRef(0);
  const seenSafetyAlertIdsRef=useRef<Set<string>>(new Set());
  const safetyAlarmSoundAtRef=useRef(0);
  const publishLiveStateRef=useRef<(()=>void)|null>(null);
  const cameraInputRef=useRef<HTMLInputElement|null>(null);
  const liveNavigationWatchRef=useRef<number|null>(null);
  const liveNavigationHeadingRef=useRef<number|null>(null);
  const liveCompassUpdatedAtRef=useRef(0);
  const lastLiveHeadingPointRef=useRef<RoutePoint|null>(null);
  const liveNavigationAlertRef=useRef(0);
  const liveNavigationConnectedToRouteRef=useRef(false);
  const liveAudioContextRef=useRef<AudioContext|null>(null);
  const active=activeProp||storedWalkActive;
  const today=new Date();
  const todayKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
  const eventIsToday=liveEvent?.rawDate===todayKey;
  const atRouteStart=Boolean(active&&routeStartedAt&&liveClock-routeStartedAt<60000);
  useEffect(()=>{
    const resume=()=>{if(document.visibilityState==="hidden")return;setLiveClock(Date.now());setLiveStats(readLiveWalkStats());setForegroundTick(value=>value+1)};
    document.addEventListener("visibilitychange",resume);
    window.addEventListener("pageshow",resume);
    return()=>{document.removeEventListener("visibilitychange",resume);window.removeEventListener("pageshow",resume)};
  },[]);
  useEffect(()=>{
    const refreshSoloWalk=()=>{try{const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");const selectedId=Number(appStorage.getItem("patikayolcusu-selected-live-event-id"));const activeId=Number(appStorage.getItem("patikayolcusu-active-event-id"));const event=events.find(item=>item.id===(activeId||selectedId));setSoloWalk(appStorage.getItem("connecttrail-solo-walk")==="true"||event?.point==="Kişisel rota"||Boolean(event&&event.id<=-1_000_000_000))}catch{setSoloWalk(appStorage.getItem("connecttrail-solo-walk")==="true")}};
    refreshSoloWalk();window.addEventListener("patikayolcusu-walk-state-updated",refreshSoloWalk);window.addEventListener("patikayolcusu-events-updated",refreshSoloWalk);window.addEventListener("storage",refreshSoloWalk);return()=>{window.removeEventListener("patikayolcusu-walk-state-updated",refreshSoloWalk);window.removeEventListener("patikayolcusu-events-updated",refreshSoloWalk);window.removeEventListener("storage",refreshSoloWalk)};
  },[]);
  useEffect(()=>{
    const refreshWalkState=()=>setStoredWalkActive(appStorage.getItem("patikayolcusu-walk-active")==="true");
    refreshWalkState();
    window.addEventListener("patikayolcusu-walk-state-updated",refreshWalkState);
    window.addEventListener("storage",refreshWalkState);
    return()=>{window.removeEventListener("patikayolcusu-walk-state-updated",refreshWalkState);window.removeEventListener("storage",refreshWalkState)};
  },[]);
  useEffect(()=>{const refreshLiveEvent=()=>{if(eventOverride){setLiveEvent({...eventOverride,routePoints:safeRoutePoints(eventOverride.routePoints)});return}try{const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");const selectedId=Number(appStorage.getItem("patikayolcusu-selected-live-event-id"));const activeId=Number(appStorage.getItem("patikayolcusu-active-event-id"));const today=new Date();const todayKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;const selectedPersonal=events.find(event=>event.id===selectedId&&(event.point==="Kişisel rota"||event.id<=-1_000_000_000));const available=events.filter(event=>event.published&&!event.cancelledAt&&!event.completedAt);const selected=available.find(event=>event.id===selectedId);const activeStored=available.find(event=>event.id===activeId);const todays=available.filter(event=>event.rawDate===todayKey).sort((a,b)=>(a.time||"").localeCompare(b.time||""));const resolved=selectedPersonal||(activeStored?.rawDate===todayKey?activeStored:null)||(selected?.rawDate===todayKey?selected:null)||todays.find(event=>event.leadGuide===currentProfileName())||todays[0]||selected||activeStored||null;setLiveEvent(resolved?{...resolved,routePoints:safeRoutePoints(resolved.routePoints)}:null);if(resolved&&resolved.rawDate===todayKey)appStorage.setItem("patikayolcusu-selected-live-event-id",String(resolved.id))}catch{setLiveEvent(null)}};refreshLiveEvent();window.addEventListener("patikayolcusu-events-updated",refreshLiveEvent);window.addEventListener("storage",refreshLiveEvent);return()=>{window.removeEventListener("patikayolcusu-events-updated",refreshLiveEvent);window.removeEventListener("storage",refreshLiveEvent)}},[eventOverride]);
  useEffect(()=>{
    const event=liveEventRef.current;
    const assignedSweep=guideAssignment==="Artçı Rehber";
    if(!event||event.id<=0||(!participantOnly&&!assignedSweep)||soloWalk||active||!eventIsToday)return;
    let stopped=false;
    let activating=false;
    const detectStartedWalk=async()=>{
      if(stopped||activating)return;
      try{
        if(!assignedSweep){
          const attendanceResponse=await apiFetch("/api/events?scope=mine");
          if(!attendanceResponse.ok)return;
          const attendance=await attendanceResponse.json() as Array<{eventId:number;status:Attendance;approved?:number}>;
          if(!attendance.some(row=>Number(row.eventId)===event.id&&row.status==="joining"&&Boolean(row.approved)))return;
        }
        const response=await apiFetch(`/api/live-walkers?eventId=${event.id}`);
        if(!response.ok)return;
        const walkers=await response.json() as LiveWalker[];
        // Match the assigned account when available; allow the API's full freshness window.
        const lead=findLiveGuideWalker(walkers,event.leadGuideUserId,event.leadGuide,Date.now(),120_000);
        if(!lead||stopped)return;
        activating=true;
        const startedAt=Date.parse(event.liveStartedAt||"")||lead.updatedAt||Date.now();
        const previous=readLiveWalkStats();
        if(!previous||previous.eventId!==event.id){
          const initial:LiveWalkStats={eventId:event.id,eventName:event.name,startedAt,lastSampleAt:startedAt,updatedAt:Date.now(),points:[],distanceKm:0,durationSeconds:Math.max(0,Math.floor((Date.now()-startedAt)/1000)),movingDurationSeconds:0,elevationProfile:[],elevationGainM:0,minElevationM:0,maxElevationM:0,averageSpeedKmh:0,maxSpeedKmh:0,stepCount:0,participantCount:approvedEventParticipants(event).length+eventStaffCount(event)};
          appStorage.setItem(liveWalkStatsKey,JSON.stringify(initial));setLiveStats(initial);
        }
        appStorage.setItem("patikayolcusu-active-event-id",String(event.id));
        appStorage.setItem("patikayolcusu-walk-active","true");
        appStorage.setItem("patikayolcusu-route-started-at",String(startedAt));
        appStorage.setItem("patikayolcusu-selected-live-event-id",String(event.id));
        setRouteStartedAt(startedAt);setLiveClock(Date.now());setStoredWalkActive(true);
        window.dispatchEvent(new Event("patikayolcusu-walk-state-updated"));
        notify(assignedSweep?"Rehber yürüyüşü başladı · Artçı GPS paylaşımı etkin":"Rehber yürüyüşü başlattı · Canlı GPS ve rota sapma uyarısı etkin");
      }catch{/* Bağlantı kurulunca sonraki kontrolde yeniden denenir. */}
    };
    void detectStartedWalk();
    const timer=window.setInterval(()=>void detectStartedWalk(),20_000);
    return()=>{stopped=true;window.clearInterval(timer)};
  },[liveEvent?.id,liveEvent?.leadGuide,liveEvent?.liveStartedAt,participantOnly,guideAssignment,soloWalk,active,eventIsToday,notify]);
  useEffect(()=>{
    setMapLayer("satellite");
    try{appStorage.setItem("patikayolcusu-map-layer","satellite")}catch{}
    const loadPhotos=()=>{setRoutePhotos(readRoutePhotoCache().filter(photo=>photo&&typeof photo.id==="string"&&typeof photo.ownerId!=="object"));};
    loadPhotos();
    setRoutePhotosVisible(appStorage.getItem("patikayolcusu-route-photos-visible")!=="false");
    window.addEventListener("patikayolcusu-route-photos-updated",loadPhotos);
    return()=>window.removeEventListener("patikayolcusu-route-photos-updated",loadPhotos);
  },[]);
  const persistLiveSettings=(next:LiveSettings,version:number,announce:boolean)=>{
    if(!liveEvent||liveEvent.id<=0)return;
    const eventId=liveEvent.id;
    liveSettingsPendingRef.current+=1;
    liveSettingsWriteRef.current=liveSettingsWriteRef.current.catch(()=>{}).then(async()=>{
      const response=await apiFetch("/api/live-walkers",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"settings",eventId,...next})});
      if(!response.ok)throw new Error();
      const saved=normalizeLiveSettings(await response.json());
      if(version===liveSettingsVersionRef.current){
        liveSettingsDirtyRef.current=false;liveSettingsDirtyEventRef.current=null;
        liveSettingsRef.current=saved;setOffRouteLimit(saved.offRouteLimit);setDataSendInterval(saved.dataSendInterval);
        appStorage.setItem("patikayolcusu-off-route-limit",String(saved.offRouteLimit));
        appStorage.setItem("patikayolcusu-data-send-interval",String(saved.dataSendInterval));
      }
    }).catch(()=>{
      if(version===liveSettingsVersionRef.current){liveSettingsDirtyRef.current=true;liveSettingsDirtyEventRef.current=eventId;if(announce)notify("Canlı ayarı sunucuya kaydedilemedi · Bağlantıyı kontrol edin")}
    }).finally(()=>{liveSettingsPendingRef.current=Math.max(0,liveSettingsPendingRef.current-1)});
  };
  useEffect(()=>{
    const eventId=liveEvent?.id;
    if(!active||!eventId||eventId<=0){setLiveSettingsLoaded(false);return}
    if(liveSettingsEventRef.current!==eventId){
      liveSettingsEventRef.current=eventId;
      liveSettingsDirtyRef.current=false;
      liveSettingsDirtyEventRef.current=null;
      liveSettingsVersionRef.current+=1;
    }
    setLiveSettingsLoaded(false);
    let stopped=false;
    const refreshSettings=async()=>{
      if(liveSettingsPendingRef.current>0)return;
      if(liveSettingsDirtyRef.current){
        if(liveSettingsDirtyEventRef.current===eventId&&liveEvent&&liveEvent.id>0)persistLiveSettings(liveSettingsRef.current,liveSettingsVersionRef.current,false);
        return;
      }
      const version=liveSettingsVersionRef.current;
      try{
        const response=await apiFetch(`/api/live-walkers?eventId=${eventId}&settings=1`);
        if(!response.ok)return;
        const settings=normalizeLiveSettings(await response.json());
        if(stopped||version!==liveSettingsVersionRef.current||liveSettingsPendingRef.current>0||liveSettingsDirtyRef.current)return;
        liveSettingsRef.current=settings;
        setOffRouteLimit(settings.offRouteLimit);setDataSendInterval(settings.dataSendInterval);
        setLiveSettingsLoaded(true);
        appStorage.setItem("patikayolcusu-off-route-limit",String(settings.offRouteLimit));
        appStorage.setItem("patikayolcusu-data-send-interval",String(settings.dataSendInterval));
      }catch{/* Bağlantı gelince sonraki kontrolde güncellenir. */}
    };
    void refreshSettings();
    const timer=window.setInterval(()=>void refreshSettings(),5_000);
    return()=>{stopped=true;window.clearInterval(timer)};
  },[active,liveEvent?.id]);
  useEffect(()=>{
    if(!navigator.geolocation){setLocationError(true);return}
    navigator.geolocation.getCurrentPosition(position=>{
      setCurrentMapPosition({lat:position.coords.latitude,lon:position.coords.longitude,ele:position.coords.altitude??undefined});
      setLocationError(false);
    },()=>setLocationError(true),{enableHighAccuracy:true,timeout:12000,maximumAge:10000});
  },[language,foregroundTick]);
  useEffect(()=>{const refreshGeneratedRoute=()=>{try{const value=JSON.parse(appStorage.getItem(liveGeneratedRouteKey)||"null");setGeneratedRoutePoints(value&&value.eventId===liveEvent?.id?safeRoutePoints(value.points):[])}catch{setGeneratedRoutePoints([])}};refreshGeneratedRoute();window.addEventListener("storage",refreshGeneratedRoute);window.addEventListener("patikayolcusu-live-route-updated",refreshGeneratedRoute);return()=>{window.removeEventListener("storage",refreshGeneratedRoute);window.removeEventListener("patikayolcusu-live-route-updated",refreshGeneratedRoute)}},[liveEvent?.id]);
  useEffect(()=>{setSharedRoutePoints([]);lastRouteTrackSentAtRef.current=0},[liveEvent?.id]);
  useEffect(()=>{
    if(active){const stats=readLiveWalkStats();const storedStartedAt=Number(appStorage.getItem("patikayolcusu-route-started-at"));const startedAt=storedStartedAt>0?storedStartedAt:stats?.startedAt||Date.now();if(!storedStartedAt)try{appStorage.setItem("patikayolcusu-route-started-at",String(startedAt))}catch{}setRouteStartedAt(startedAt);setLiveClock(Date.now());setLiveStats(stats)}
    else{setRouteStartedAt(0);setLiveStats(null)}
  },[active]);
  useEffect(()=>{
    const eventId=liveEvent?.id;
    if(!active||typeof eventId!=="number")return;
    const applySamples=(input:Array<{kind?:string;sessionId?:number;latitude?:number;longitude?:number;altitude?:number|null;accuracy?:number;speed?:number|null;time?:number}>)=>{
      const samples=input.filter(sample=>sample.kind==="live"&&sample.sessionId===eventId&&Number.isFinite(sample.latitude)&&Number.isFinite(sample.longitude)).map(sample=>({latitude:Number(sample.latitude),longitude:Number(sample.longitude),altitude:sample.altitude,speed:sample.speed,time:Number(sample.time)||Date.now(),accuracy:Number.isFinite(sample.accuracy)?Number(sample.accuracy):999}));
      if(!samples.length)return;
      const next=appendBackgroundLivePoints(eventId,samples);
      const alreadySaved=readLiveWalkStats();
      const latestSampleTime=Math.max(...samples.map(sample=>sample.time));
      const acknowledgedThrough=Math.max(next?.lastSampleAt||0,alreadySaved?.lastSampleAt||0,latestSampleTime);
      if(acknowledgedThrough)acknowledgeConnectTrailBackgroundLocations("live",eventId,acknowledgedThrough);
      if(!next)return;
      const last=samples.sort((a,b)=>a.time-b.time).at(-1)!;
      const point={lat:last.latitude,lon:last.longitude,ele:typeof last.altitude==="number"?last.altitude:undefined};
      latestLocationRef.current=point;
      setCurrentMapPosition(point);setLiveNavigationPosition(point);
      if(Date.now()-liveStatsRenderedAtRef.current>=2500){setLiveStats(next);liveStatsRenderedAtRef.current=Date.now()}
      if(canManageLive&&Date.now()-generatedRouteRenderedAtRef.current>=4000){appStorage.setItem(liveGeneratedRouteKey,JSON.stringify({eventId,points:next.points}));setGeneratedRoutePoints(next.points);generatedRouteRenderedAtRef.current=Date.now();window.dispatchEvent(new Event("patikayolcusu-live-route-updated"))}
      if(document.visibilityState==="hidden")publishLiveStateRef.current?.();
    };
    const syncBackground=()=>{if(document.visibilityState!=="hidden")applySamples(readConnectTrailBackgroundLocations("live",eventId))};
    syncBackground();
    const onBackground=(event:Event)=>applySamples([(event as CustomEvent).detail||{}]);
    window.addEventListener("connecttrail-background-location",onBackground);
    window.addEventListener("pageshow",syncBackground);
    document.addEventListener("visibilitychange",syncBackground);
    void startConnectTrailBackgroundTracking(eventId,"live");
    return()=>{window.removeEventListener("connecttrail-background-location",onBackground);window.removeEventListener("pageshow",syncBackground);document.removeEventListener("visibilitychange",syncBackground);const stillActive=appStorage.getItem("patikayolcusu-walk-active")==="true"&&Number(appStorage.getItem("patikayolcusu-active-event-id"))===eventId;if(!stillActive)void stopConnectTrailBackgroundTracking()}
  },[active,liveEvent?.id,liveEvent?.routePoints,canManageLive]);
  useEffect(()=>{
    if(!active)return;
    const refreshClock=()=>setLiveClock(Date.now());
    const refreshMetrics=()=>{const stored=readLiveWalkStats();setLiveStats(current=>stored&&current?.eventId===stored.eventId?{...stored,points:current.points}:stored)};
    refreshClock();refreshMetrics();
    const clockTimer=window.setInterval(refreshClock,1000);
    const metricsTimer=window.setInterval(refreshMetrics,5000);
    return()=>{window.clearInterval(clockTimer);window.clearInterval(metricsTimer)};
  },[active]);
  useEffect(()=>{
    const refreshProfile=()=>{try{const profile=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}");const guides:Guide[]=JSON.parse(appStorage.getItem("patikayolcusu-guides")||"[]");const name=profile.name||currentProfileName();const photo=accountPhoto||profile.photo||guides.find(guide=>guide.name===name)?.photo||"";avatarThumbnailReadyRef.current=!photo;setParticipantPhoto(photo);setParticipantName(name)}catch{avatarThumbnailReadyRef.current=true/* Baş harfli yedek işaret korunur. */}};
    refreshProfile();
    window.addEventListener("patikayolcusu-member-profile-updated",refreshProfile);
    window.addEventListener("patikayolcusu-guides-updated",refreshProfile);
    window.addEventListener("storage",refreshProfile);
    return()=>{window.removeEventListener("patikayolcusu-member-profile-updated",refreshProfile);window.removeEventListener("patikayolcusu-guides-updated",refreshProfile);window.removeEventListener("storage",refreshProfile)};
  },[accountPhoto]);
  useEffect(()=>{let cancelled=false;if(!participantPhoto){setAvatarThumbnail("");return}avatarThumbnailReadyRef.current=false;const image=new Image();image.onload=()=>{if(cancelled)return;const canvas=document.createElement("canvas");canvas.width=96;canvas.height=96;canvas.getContext("2d")?.drawImage(image,0,0,96,96);setAvatarThumbnail(canvas.toDataURL("image/jpeg",.72));avatarThumbnailReadyRef.current=true};image.onerror=()=>{if(!cancelled){setAvatarThumbnail("");avatarThumbnailReadyRef.current=true}};image.src=participantPhoto;return()=>{cancelled=true}},[participantPhoto]);
  useEffect(()=>{latestLocationRef.current=liveNavigationPosition||currentMapPosition},[liveNavigationPosition,currentMapPosition]);
  useEffect(()=>{avatarThumbnailRef.current=avatarThumbnail;participantNameRef.current=participantName},[avatarThumbnail,participantName]);
  useEffect(()=>{
    const eventId=liveEvent?.id;
    if(!active||!eventId||eventId<=0){setLiveWalkers([]);return}
    let stopped=false;let unavailable=false;let accessDeniedReported=false;let lastSharedPhoto:string|undefined;
    const reportAccessDenied=()=>{if(accessDeniedReported||stopped)return;accessDeniedReported=true;notifyRef.current("Canlı konum sunucu tarafından reddedildi · Artçı atamasını veya katılım onayını kontrol edin.")};
    const reportMissingEvent=()=>{if(unavailable||stopped)return;unavailable=true;setLiveWalkers([]);if(!canManageLive&&!soloWalkRef.current){appStorage.removeItem("patikayolcusu-walk-active");appStorage.removeItem("patikayolcusu-active-event-id");setStoredWalkActive(false);void stopConnectTrailBackgroundTracking();window.dispatchEvent(new Event("patikayolcusu-walk-state-updated"))}notifyRef.current("Etkinlik sunucuda canlı görünmüyor · Bu cihazdaki canlı paylaşım durduruldu.")};
    const publish=async()=>{const point=latestLocationRef.current;if(!point||stopped||unavailable)return;const photo=avatarThumbnailRef.current;const body:{eventId:number;name:string;lat:number;lon:number;photo?:string|null;routePoints?:RoutePoint[];trackStartedAt?:number}={eventId,name:participantNameRef.current,lat:point.lat,lon:point.lon};if(avatarThumbnailReadyRef.current&&lastSharedPhoto!==photo)body.photo=photo||null;const trackStats=canManageLive?readLiveWalkStats():null;let generatedPoints:RoutePoint[]=[];if(canManageLive)try{const saved=JSON.parse(appStorage.getItem(liveGeneratedRouteKey)||"null") as {eventId?:number;points?:unknown}|null;if(saved?.eventId===eventId)generatedPoints=safeRoutePoints(saved.points)}catch{}const guidePoints=trackStats?.eventId===eventId&&trackStats.points.length>1?safeRoutePoints(trackStats.points):generatedPoints;if(canManageLive&&guidePoints.length>1&&Date.now()-lastRouteTrackSentAtRef.current>=dataSendInterval*1000){body.routePoints=compactLiveRoutePoints(guidePoints);body.trackStartedAt=trackStats?.eventId===eventId?trackStats.startedAt:Number(appStorage.getItem("patikayolcusu-route-started-at"))||Date.now()}try{const response=await apiFetch("/api/live-walkers",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});if(response.status===404){reportMissingEvent();return}if(response.status===403){reportAccessDenied();return}if(response.ok){if(Object.hasOwn(body,"photo"))lastSharedPhoto=photo;if(body.routePoints)lastRouteTrackSentAtRef.current=Date.now()}}catch{}};
    const refresh=async()=>{if(stopped||unavailable)return;try{const response=await apiFetch("/api/live-walkers?eventId="+eventId);if(response.status===404){reportMissingEvent();return}if(response.status===403){reportAccessDenied();return}if(!response.ok)return;const walkers=await response.json() as LiveWalker[];if(stopped||!Array.isArray(walkers))return;setLiveWalkers(current=>walkers.filter(walker=>walker&&typeof walker.name==="string"&&Number.isFinite(walker.lat)&&Number.isFinite(walker.lon)).map(walker=>{const prior=current.find(item=>item.userId===walker.userId);const moved=prior?personalRoutePointDistanceMeters({lat:prior.lat,lon:prior.lon},{lat:walker.lat,lon:walker.lon}):0;return {...walker,heading:prior&&moved>=5?personalRouteBearing({lat:prior.lat,lon:prior.lon},{lat:walker.lat,lon:walker.lon}):prior?.heading}}));const validAvatarIds=new Set(walkers.filter(walker=>walker&&typeof walker.name==="string"&&Number.isFinite(walker.lat)&&Number.isFinite(walker.lon)&&walker.hasAvatar&&!walker.self).map(walker=>walker.userId));for(const [avatarUserId,cached] of Object.entries(walkerAvatarCacheRef.current)){if(validAvatarIds.has(avatarUserId))continue;URL.revokeObjectURL(cached.url);delete walkerAvatarCacheRef.current[avatarUserId];setWalkerAvatars(current=>{if(!(avatarUserId in current))return current;const next={...current};delete next[avatarUserId];return next})}for(const walker of walkers.filter(walker=>walker&&typeof walker.name==="string"&&Number.isFinite(walker.lat)&&Number.isFinite(walker.lon))){if(walker.self||!walker.hasAvatar)continue;const cached=walkerAvatarCacheRef.current[walker.userId];if(cached&&Date.now()-cached.fetchedAt<60_000)continue;const avatarResponse=await apiFetch("/api/live-walkers?eventId="+eventId+"&avatar="+encodeURIComponent(walker.userId));if(!avatarResponse.ok||stopped)continue;const url=URL.createObjectURL(await avatarResponse.blob());if(stopped){URL.revokeObjectURL(url);return}if(cached)URL.revokeObjectURL(cached.url);walkerAvatarCacheRef.current[walker.userId]={url,fetchedAt:Date.now()};setWalkerAvatars(current=>({...current,[walker.userId]:url}))}}catch{}};
    const publishAndRefresh=()=>{void publish().then(refresh)};
    publishLiveStateRef.current=publishAndRefresh;
    publishAndRefresh();
    const timer=window.setInterval(publishAndRefresh,dataSendInterval*1000);
    return()=>{stopped=true;window.clearInterval(timer);if(publishLiveStateRef.current===publishAndRefresh)publishLiveStateRef.current=null;setLiveWalkers([])};
  },[active,liveEvent?.id,canManageLive,dataSendInterval]);
  useEffect(()=>{
    const eventId=liveEvent?.id;
    if(!active||!eventId||eventId<=0)return;
    return()=>{void apiFetch(`/api/live-walkers?eventId=${eventId}`,{method:"DELETE"}).catch(()=>{})};
  },[active,liveEvent?.id]);
  useEffect(()=>{
    const eventId=liveEvent?.id;
    if(!active||!eventId||eventId<=0||canManageLive)return;
    let stopped=false;
    const refreshGuideRoute=async()=>{
      try{
        const response=await apiFetch(`/api/live-walkers?eventId=${eventId}&track=1`);
        if(!response.ok||stopped)return;
        const track=await response.json() as {points?:RoutePoint[];source?:string};
        if(!Array.isArray(track.points)||stopped)return;
        if(track.source==="planned"){setSharedRoutePoints([]);return}
        const points=safeRoutePoints(track.points);
        setSharedRoutePoints(current=>points.length>=2?points:current);
      }catch{/* Yeniden denemeyi canlı konum döngüsü sürdürür. */}
    };
    void refreshGuideRoute();
    const timer=window.setInterval(()=>void refreshGuideRoute(),5_000);
    return()=>{stopped=true;window.clearInterval(timer)};
  },[active,liveEvent?.id,canManageLive]);
  useEffect(()=>{
    const eventId=liveEvent?.id;
    if(!active||!guideView||!eventId||eventId<=0){setSafetyAlerts([]);return}
    let stopped=false;
    const refreshAlerts=async()=>{
      try{
        const response=await apiFetch(`/api/live-walkers?eventId=${eventId}&alerts=1`);
        if(!response.ok)return;
        const alerts=await response.json() as LiveSafetyAlert[];
        if(stopped||!Array.isArray(alerts))return;
        setSafetyAlerts(alerts);
        let hasNewAlert=false;
        for(const alert of alerts){
          if(seenSafetyAlertIdsRef.current.has(alert.id))continue;
          seenSafetyAlertIdsRef.current.add(alert.id);
          hasNewAlert=true;
          notifyRef.current(alert.kind==="sos"?`SOS · ${alert.name} yardım istiyor`:`Rota uyarısı · ${alert.name} rotadan ${Math.round(alert.distanceM||0)} m uzaklaştı`);
        }
        if(!alerts.length){safetyAlarmSoundAtRef.current=0;return}
        const now=Date.now();
        if(hasNewAlert||now-safetyAlarmSoundAtRef.current>=15_000){
          safetyAlarmSoundAtRef.current=now;
          playLiveNavigationAlertRef.current();
        }
      }catch{}
    };
    void refreshAlerts();
    const timer=window.setInterval(()=>void refreshAlerts(),5_000);
    return()=>{stopped=true;window.clearInterval(timer)};
  },[active,guideView,liveEvent?.id]);
  useEffect(()=>()=>{Object.values(walkerAvatarCacheRef.current).forEach(avatar=>URL.revokeObjectURL(avatar.url))},[]);
  const initials=(name:string)=>name.split(" ").map(part=>part[0]).join("").slice(0,2).toLocaleUpperCase("tr-TR");
  const saveLiveSettings=(next:LiveSettings)=>{
    liveSettingsRef.current=next;setOffRouteLimit(next.offRouteLimit);setDataSendInterval(next.dataSendInterval);
    appStorage.setItem("patikayolcusu-off-route-limit",String(next.offRouteLimit));
    appStorage.setItem("patikayolcusu-data-send-interval",String(next.dataSendInterval));
    liveSettingsVersionRef.current+=1;const version=liveSettingsVersionRef.current;
    if(!liveEvent||liveEvent.id<=0){liveSettingsDirtyRef.current=false;liveSettingsDirtyEventRef.current=null;return}
    liveSettingsDirtyRef.current=true;liveSettingsDirtyEventRef.current=liveEvent.id;
    persistLiveSettings(next,version,true);
  };
  const chooseOffRouteLimit=(value:LiveInterval)=>{
    if(!canChangeOffRouteLimit)return;
    saveLiveSettings({...liveSettingsRef.current,offRouteLimit:value});
  };
  const chooseDataSendInterval=(value:LiveInterval)=>{
    if(!canChangeOffRouteLimit)return;
    saveLiveSettings({...liveSettingsRef.current,dataSendInterval:value});
  };
  const chooseMapLayer=(layer:MapLayer)=>{setMapLayer(layer);appStorage.setItem("patikayolcusu-map-layer",layer)};
  const liveOfflineDownload=useOfflineRouteSatelliteDownload({notify,language,name:liveEvent?.name,onStart:()=>chooseMapLayer("satellite")});
  useEffect(()=>{
    const syncOfflineLayer=()=>{if(typeof navigator!=="undefined"&&navigator.onLine===false&&hasOfflineSatelliteMap())chooseMapLayer("satellite")};
    syncOfflineLayer();window.addEventListener("offline",syncOfflineLayer);
    return()=>window.removeEventListener("offline",syncOfflineLayer);
  },[]);
  const unlockLiveAudio=()=>{try{const AudioContextClass=window.AudioContext||(window as typeof window&{webkitAudioContext:typeof AudioContext}).webkitAudioContext;if(!liveAudioContextRef.current)liveAudioContextRef.current=new AudioContextClass();if(liveAudioContextRef.current.state==="suspended")void liveAudioContextRef.current.resume()}catch{/* Ses desteklenmese de titreşim ve görsel uyarı çalışır. */}};
  const playLiveNavigationAlert=()=>{try{unlockLiveAudio();const context=liveAudioContextRef.current;if(!context)return;const start=context.currentTime+.02;[0,.22,.44].forEach((delay,index)=>{const oscillator=context.createOscillator();const gain=context.createGain();oscillator.type="square";oscillator.frequency.value=index===1?660:880;gain.gain.setValueAtTime(.0001,start+delay);gain.gain.exponentialRampToValueAtTime(.22,start+delay+.02);gain.gain.exponentialRampToValueAtTime(.0001,start+delay+.18);oscillator.connect(gain);gain.connect(context.destination);oscillator.start(start+delay);oscillator.stop(start+delay+.2)});if(typeof navigator.vibrate==="function")navigator.vibrate([250,100,250,100,350])}catch{}};
  playLiveNavigationAlertRef.current=playLiveNavigationAlert;
  useEffect(()=>{
    if(!active)return;
    const unlock=()=>unlockLiveAudio();
    window.addEventListener("pointerdown",unlock,{passive:true});
    window.addEventListener("touchstart",unlock,{passive:true});
    window.addEventListener("keydown",unlock);
    return()=>{window.removeEventListener("pointerdown",unlock);window.removeEventListener("touchstart",unlock);window.removeEventListener("keydown",unlock)};
  },[active]);
  const beginLiveRoute=()=>{unlockLiveAudio();setMapZoom(1.05);setLiveNavigationStatus({kind:"ready",message:language==="en"?"Live tracking started from your location":"Canlı takip bulunduğunuz konumdan başladı"});onStart()};
  const acknowledgeSafetyAlert=async(alert:LiveSafetyAlert)=>{if(!guideView||!liveEvent||acknowledgingAlertId)return;setAcknowledgingAlertId(alert.id);try{const response=await apiFetch(`/api/live-walkers?eventId=${liveEvent.id}&alertId=${encodeURIComponent(alert.id)}`,{method:"DELETE"});if(!response.ok)throw new Error();setSafetyAlerts(current=>current.filter(item=>item.id!==alert.id));notify(alert.kind==="sos"?"SOS alarmı onaylandı ve kapatıldı":"Rota uyarısı kapatıldı")}catch{notify("Alarm kaldırılamadı · Bağlantıyı kontrol edip yeniden deneyin")}finally{setAcknowledgingAlertId(null)}};
  const clearLiveCameraReturn=()=>{try{appStorage.removeItem("patikayolcusu-live-camera-return-at")}catch{}};
  const openRouteCamera=()=>{try{appStorage.setItem("patikayolcusu-live-camera-return-at",String(Date.now()))}catch{}cameraInputRef.current?.click()};
  const captureRoutePhoto=async(file?:File)=>{
    if(!file){clearLiveCameraReturn();return}
    if(!active){clearLiveCameraReturn();notify("Fotoğraf konumu yalnızca yürüyüş sırasında kaydedilebilir");return}
    const routeName=liveEvent?.name||"Yeni yürüyüş rotası";
    if(routePhotos.filter(photo=>photo.routeName===routeName&&(photo.ownerId===photoOwnerId||(!photo.ownerId&&photo.guideName===participantName))).length>=5){clearLiveCameraReturn();notify("Bu parkurda her kullanıcı en fazla 5 koordinatlı fotoğraf kaydedebilir");return}
    if(!file.type.startsWith("image/")){clearLiveCameraReturn();notify("Lütfen yalnızca fotoğraf dosyası seçin");return}
    setPhotoSaving(true);
    try{
      const position=await new Promise<GeolocationPosition>((resolve,reject)=>{if(!navigator.geolocation){reject(new Error("gps"));return}navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,timeout:10000,maximumAge:0})});
      const dataUrl=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error("read"));reader.onload=()=>{const image=new Image();image.onerror=()=>reject(new Error("image"));image.onload=()=>{const scale=Math.min(1,1080/Math.max(image.width,image.height));const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));canvas.getContext("2d")?.drawImage(image,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL("image/jpeg",.78))};image.src=String(reader.result||"")};reader.readAsDataURL(file)});
      const routePositions=[[22,76],[34,65],[47,55],[58,45],[70,34],[81,23]];const marker=routePositions[eventRoutePhotos.length%routePositions.length];
      const photo:RoutePhoto={id:`route-photo-${Date.now()}`,dataUrl,routeName,eventId:liveEvent?.id,capturedAt:new Date().toISOString(),latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:Math.round(position.coords.accuracy),altitude:position.coords.altitude===null?null:Math.round(position.coords.altitude),guideName:participantName,ownerId:photoOwnerId,ownerName:participantName,ownerRole:photoOwnerRole,syncStatus:"pending",x:marker[0],y:marker[1]};
      const next=[...routePhotos,photo];setRoutePhotos(next);writeRoutePhotoCache(next);setRoutePhotosVisible(true);appStorage.setItem("patikayolcusu-route-photos-visible","true");
      const uploaded=await uploadRoutePhotoToServer(photo);
      if(uploaded){setRoutePhotos(current=>{const replaced=current.map(item=>item.id===photo.id?uploaded:item);writeRoutePhotoCache(replaced);return replaced});setSelectedRoutePhoto(current=>current?.id===photo.id?uploaded:current);notify("Fotoğraf koordinatıyla rotaya kaydedildi")}
      else notify("Fotoğraf koordinatıyla cihazda kaydedildi · Bağlantı gelince gönderilecek");
    }catch{notify("Konum alınamadı · GPS iznini açıp fotoğrafı yeniden çekin")}finally{setPhotoSaving(false);clearLiveCameraReturn();if(cameraInputRef.current)cameraInputRef.current.value=""}
  };
  const deleteRoutePhoto=async(photo:RoutePhoto)=>{if(photo.key){try{const response=await apiFetch("/api/route-photos",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({key:photo.key})});if(!response.ok)throw new Error()}catch{notify("Rota fotoğrafı sunucudan silinemedi · Bağlantıyı kontrol edin");return}}const next=readRoutePhotoCache().filter(item=>item.id!==photo.id);setRoutePhotos(current=>current.filter(item=>item.id!==photo.id));writeRoutePhotoCache(next);setSelectedRoutePhoto(null);notify("Rota fotoğrafı silindi")};
  const changeMapZoom=(change:number)=>setMapZoom(current=>Math.min(2.5,Math.max(1,Number((current+change).toFixed(1)))));
  const centerMap=()=>{setMapZoom(1);setMapRecenterToken(value=>value+1);notify("Harita konumunuza merkezlendi")};
  const mapLayers:{id:MapLayer;icon:string;label:string}[]=[{id:"standard",icon:"▦",label:"Harita"},{id:"satellite",icon:"◉",label:"Uydu"},{id:"terrain",icon:"⌁",label:"Topografya"}];
  const eventLiveStats=matchingLiveStats(liveStats,liveEvent?.id);
  const eventLivePoints=eventLiveStats?.points;
  const walkedMapPoints=active&&eventLivePoints?liveRouteDisplayPoints(eventLivePoints):[];
  const hasPlannedLiveRoute=Boolean(liveEvent?.routePoints&&liveEvent.routePoints.length>1);
  const actualWalkedRoute=canManageLive?generatedRoutePoints:sharedRoutePoints.length?sharedRoutePoints:soloWalk?walkedMapPoints:[];
  const routePointsForMap=selectLiveRouteForViewer({plannedRoute:liveEvent?.routePoints||[],guideRoute:canManageLive?generatedRoutePoints:sharedRoutePoints,ownRoute:walkedMapPoints,isAssignedGuide:canManageLive,soloWalk});
  const liveMapPoints=liveRouteDisplayPoints(routePointsForMap);
  const liveMapPointsRef=useRef<RoutePoint[]>(liveMapPoints);
  liveMapPointsRef.current=liveMapPoints;
  const walkedMapOverlay=hasPlannedLiveRoute&&actualWalkedRoute.length>1?actualWalkedRoute:[];
  const hasLiveRoute=liveMapPoints.length>1;
  const fallbackMapPoint:RoutePoint=currentMapPosition||{lat:39,lon:35};
  const liveRouteStartUrl=liveEvent?.routePoints&&liveEvent.routePoints.length>1?routeStartDirectionsUrl(liveEvent.routePoints[0]):null;
  const canCheckLiveRoute=hasPlannedLiveRoute||(!guideView&&sharedRoutePoints.length>1);
  useEffect(()=>{liveNavigationConnectedToRouteRef.current=Boolean(active&&!canCheckLiveRoute)},[active,liveEvent?.id,canCheckLiveRoute]);
  useEffect(()=>{if(!active)return;const update=(event:DeviceOrientationEvent)=>{const iosHeading=(event as DeviceOrientationEvent&{webkitCompassHeading?:number}).webkitCompassHeading;const heading=typeof iosHeading==="number"?iosHeading:typeof event.alpha==="number"?360-event.alpha:null;if(heading!==null&&Number.isFinite(heading)){liveCompassUpdatedAtRef.current=Date.now();liveNavigationHeadingRef.current=heading;setLiveNavigationHeading(heading)}};window.addEventListener("deviceorientation",update);return()=>window.removeEventListener("deviceorientation",update)},[active]);
  useEffect(()=>{
    if(!active){if(liveNavigationWatchRef.current!==null&&navigator.geolocation)navigator.geolocation.clearWatch(liveNavigationWatchRef.current);liveNavigationWatchRef.current=null;setLiveNavigationPosition(null);setLiveNavigationHeading(null);liveCompassUpdatedAtRef.current=0;liveNavigationHeadingRef.current=null;lastLiveHeadingPointRef.current=null;setLiveNavigationBearing(null);setLiveNavigationStatus(null);liveNavigationConnectedToRouteRef.current=false;return}
    setMapZoom(1.05);setLiveNavigationStatus(!canCheckLiveRoute?{kind:"saving",message:language==="en"?"Saving":"Kaydediliyor"}:{kind:"ready",message:language==="en"?"Live tracking records from your location; follow the nearest route point":"Canlı kayıt bulunduğunuz yerden başlıyor · En yakın rota noktasına yönelin"});
    if(!navigator.geolocation){setLiveNavigationStatus({kind:"warning",message:language==="en"?"Location is unavailable on this device":"Bu cihazda konum kullanılamıyor"});return}
    liveNavigationWatchRef.current=navigator.geolocation.watchPosition(position=>{const current={lat:position.coords.latitude,lon:position.coords.longitude,ele:position.coords.altitude===null?undefined:position.coords.altitude};setLiveNavigationPosition(current);setCurrentMapPosition(current);const sampleAt=Number(position.timestamp)||Date.now();const next=appendBackgroundLivePoint(liveEvent?.id||0,current,sampleAt,position.coords.accuracy,position.coords.speed,position.coords.altitudeAccuracy ?? undefined);if(next&&next.eventId===liveEvent?.id){const updatedAt=Date.now();if(updatedAt-liveStatsRenderedAtRef.current>=2500){setLiveStats(next);liveStatsRenderedAtRef.current=updatedAt}if(canManageLive&&updatedAt-generatedRouteRenderedAtRef.current>=4000){appStorage.setItem(liveGeneratedRouteKey,JSON.stringify({eventId:liveEvent?.id,points:next.points}));setGeneratedRoutePoints(next.points);generatedRouteRenderedAtRef.current=updatedAt;window.dispatchEvent(new Event("patikayolcusu-live-route-updated"))}}const gpsHeading=typeof position.coords.heading==="number"&&Number.isFinite(position.coords.heading)?position.coords.heading:null;const lastHeadingPoint=lastLiveHeadingPointRef.current;const moved=lastHeadingPoint?personalRoutePointDistanceMeters(lastHeadingPoint,current):0;const movementHeading=lastHeadingPoint&&moved>=12?personalRouteBearing(lastHeadingPoint,current):null;if(!lastHeadingPoint||moved>=12)lastLiveHeadingPointRef.current=current;const compassRecent=Date.now()-liveCompassUpdatedAtRef.current<1500;const mapHeading=compassRecent?null:((position.coords.speed??0)>=.8?gpsHeading:null)??movementHeading;if(mapHeading!==null){liveNavigationHeadingRef.current=mapHeading;setLiveNavigationHeading(mapHeading)}if(!canCheckLiveRoute){setLiveNavigationStatus({kind:"saving",message:language==="en"?"Saving":"Kaydediliyor"});return}if(!liveSettingsLoadedRef.current){setLiveNavigationStatus({kind:"start",message:language==="en"?"Loading guide safety settings…":"Rehberin güvenlik ayarları alınıyor…"});return}if(!Number.isFinite(position.coords.accuracy)||position.coords.accuracy>80){setLiveNavigationStatus({kind:"start",message:language==="en"?"GPS accuracy is too low to check the route boundary":"GPS hassasiyeti düşük · Rota sınırı alarmı için konum bekleniyor"});return}const routePoints=liveMapPointsRef.current;if(routePoints.length<2)return;const nearest=personalRouteNearestPoint(current,routePoints);const targetIndex=Math.min(routePoints.length-1,Math.max(1,nearest.index+1));const routeTarget=liveNavigationConnectedToRouteRef.current?routePoints[targetIndex]:routePoints[nearest.index];const bearing=personalRouteBearing(current,routeTarget);setLiveNavigationBearing(bearing);const now=Date.now();const warn=(kind:"warning"|"wrong",message:string)=>{setLiveNavigationStatus({kind,message});if(now-liveNavigationAlertRef.current>30000){liveNavigationAlertRef.current=now;playLiveNavigationAlertRef.current()}};if(!liveNavigationConnectedToRouteRef.current&&nearest.distance<=30){liveNavigationConnectedToRouteRef.current=true;setLiveNavigationStatus({kind:"ready",message:language==="en"?"On route · Follow the arrow":"Rotaya bağlandınız · Oku takip edin"})}if(!liveNavigationConnectedToRouteRef.current){setLiveNavigationStatus({kind:"start",message:language==="en"?`${Math.round(nearest.distance)} m to the nearest point on the route · GPS recording continues`:`Rota üzerindeki en yakın noktaya ${Math.round(nearest.distance)} m · GPS kaydı sürüyor`});return}if(isOffRoute(nearest.distance,position.coords.accuracy,offRouteLimitRef.current)){warn("warning",language==="en"?`You are ${Math.round(nearest.distance)} metres off the route.`:`Rotadan ${Math.round(nearest.distance)} metre saptınız.`);if(!soloWalk&&liveEvent?.id&&Date.now()-offRouteReportAtRef.current>=60_000){offRouteReportAtRef.current=Date.now();void apiFetch("/api/live-walkers",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"off-route",eventId:liveEvent.id,name:participantNameRef.current,lat:current.lat,lon:current.lon,distanceM:Math.round(nearest.distance)})}).then(response=>{if(!response.ok)notifyRef.current("Rota dışı uyarısı rehbere iletilemedi · Bağlantıyı kontrol edin")}).catch(()=>notifyRef.current("Rota dışı uyarısı rehbere iletilemedi · Bağlantıyı kontrol edin"))}return}const heading=gpsHeading??liveNavigationHeadingRef.current;if((position.coords.speed??0)>.6&&heading!==null&&personalRouteHeadingDifference(bearing,heading)>105){warn("wrong",language==="en"?"Wrong direction.":"Yanlış yöndesiniz.");return}setLiveNavigationStatus({kind:"ready",message:language==="en"?"On route · Follow the arrow":"Rotadasınız · Oku takip edin"})},()=>setLiveNavigationStatus({kind:"warning",message:language==="en"?"Location could not be obtained. Check GPS permission.":"Konum alınamadı. GPS iznini kontrol edin."}),{enableHighAccuracy:true,maximumAge:2500,timeout:15000});
    return()=>{if(liveNavigationWatchRef.current!==null)navigator.geolocation.clearWatch(liveNavigationWatchRef.current);liveNavigationWatchRef.current=null}
  },[active,liveEvent?.id,language,guideView,soloWalk,canCheckLiveRoute,foregroundTick,canManageLive]);
  const cancelSosHold=()=>{if(sosHoldTimerRef.current!==null)window.clearTimeout(sosHoldTimerRef.current);sosHoldTimerRef.current=null;setSosHolding(false)};
  const beginSosHold=()=>{
    if(!active||!liveEvent||liveEvent.id<=0||sosSending||sosHoldTimerRef.current!==null)return;
    setSosSent(false);setSosHolding(true);
    sosHoldTimerRef.current=window.setTimeout(()=>{
      sosHoldTimerRef.current=null;setSosHolding(false);setSosSending(true);
      const point=latestLocationRef.current||currentMapPosition;
      if(!point){setSosSending(false);notify("SOS gönderilemedi · GPS konumu alınamadı");return}
      void apiFetch("/api/live-walkers",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"sos",eventId:liveEvent.id,name:participantNameRef.current,lat:point.lat,lon:point.lon})}).then(response=>{
        if(!response.ok)throw new Error("SOS sunucuya ulaştırılamadı");
        setSosSent(true);notify("SOS rehbere gönderildi · Yardım için acil numarayı da arayın")
      }).catch(()=>notify("SOS gönderilemedi · Telefon bağlantısını kontrol edin ve acil numarayı arayın")).finally(()=>setSosSending(false));
    },3_000);
  };
  const effectiveStartedAt=(eventLiveStats?.startedAt||0)||routeStartedAt||Number(appStorage.getItem("patikayolcusu-route-started-at"))||0;
  const elapsedTime=formatLiveElapsedTime(active?effectiveStartedAt:0,liveClock);
  const liveDistance=active?`${(liveStats?.distanceKm||0).toLocaleString(language==="en"?"en-US":"tr-TR",{minimumFractionDigits:1,maximumFractionDigits:2})} km`:"0,0 km";
  const plannedElevationGain=personalRouteElevation(liveEvent?.routePoints||[])?.gain||0;
  const difficultyDistance=active?(liveStats?.distanceKm||0):(liveEvent?.routeDistanceKm||0);
  const difficultyElevation=active?(liveStats?.elevationGainM||0):plannedElevationGain;
  const liveDifficulty=calculateRouteDifficulty(difficultyDistance,difficultyElevation,"walk");
  const liveDifficultyLabel=language==="en"?(liveDifficulty==="Kolay"?"Easy":liveDifficulty==="Orta"?"Moderate":"Hard"):liveDifficulty;
  return <div className={`live-map map-layer-${mapLayer} ${participantOnly?"participant-map":"guide-map"} participant-platform-live ${active?"live-navigation-active":""}`} onPointerDownCapture={unlockLiveAudio}>
    <div className="live-real-route">{hasLiveRoute?<RealRouteMap points={liveMapPoints} interactive={false} layer={mapLayer} navigationActive={active} showFinishMarker={hasPlannedLiveRoute||!active} followPoint={liveNavigationPosition||currentMapPosition} navigationHeading={liveNavigationHeading} navigationBearing={liveNavigationBearing} zoomMultiplier={mapZoom} onZoomMultiplierChange={setMapZoom} panEnabled recenterToken={mapRecenterToken} walkedPoints={walkedMapOverlay} selfMarker={{name:participantName,photo:participantPhoto,onClick:()=>setSelectedPerson({name:participantName,role:"Sen",photo:participantPhoto})}} walkers={liveWalkers} walkerAvatars={walkerAvatars} leadGuideUserId={liveEvent?.leadGuideUserId} leadGuideName={liveEvent?.leadGuide} sweepGuideUserId={liveEvent?.sweepGuideUserId} sweepGuideName={liveEvent?.sweepGuide} onSelectWalker={walker=>setSelectedPerson({name:walker.name,role:eventStaffRole(liveEvent||{leadGuide:"",sweepGuide:""},walker.name)||"Katılımcı",photo:walkerAvatars[walker.userId]})}/>:<RealRouteMap points={[fallbackMapPoint]} interactive={false} layer={mapLayer} navigationActive={active} followPoint={liveNavigationPosition||currentMapPosition} navigationHeading={liveNavigationHeading} showRoute={false} zoomMultiplier={mapZoom} onZoomMultiplierChange={setMapZoom} panEnabled recenterToken={mapRecenterToken} walkedPoints={walkedMapOverlay} selfMarker={{name:participantName,photo:participantPhoto,onClick:()=>setSelectedPerson({name:participantName,role:"Sen",photo:participantPhoto})}} walkers={liveWalkers} walkerAvatars={walkerAvatars} leadGuideUserId={liveEvent?.leadGuideUserId} leadGuideName={liveEvent?.leadGuide} sweepGuideUserId={liveEvent?.sweepGuideUserId} sweepGuideName={liveEvent?.sweepGuide} onSelectWalker={walker=>setSelectedPerson({name:walker.name,role:"Katılımcı",photo:walkerAvatars[walker.userId]})}/>}</div>{!currentMapPosition&&!hasLiveRoute&&<div className="live-location-hint" role="status">{locationError?(language==="en"?"Location unavailable. Allow location access to center the map.":"Konum alınamadı. Haritayı konumunuza taşımak için konum izni verin."):(language==="en"?"Getting your location…":"Konumunuz alınıyor…")}</div>}<div className="terrain-lines"/><button className="map-back" onClick={onGoHome} aria-label="Haritadan çık"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M15 8l4 4-4 4"/><path d="M19 12H9"/></svg></button>
    {active&&liveNavigationStatus&&<div className={`live-navigation-status ${liveNavigationStatus.kind}`} role="status" aria-live="assertive"><span>{liveNavigationStatus.kind==="saving"?"↻":liveNavigationStatus.kind==="warning"||liveNavigationStatus.kind==="wrong"?"!":"⌖"}</span><b>{liveNavigationStatus.message}</b></div>}{guideView&&safetyAlerts.length>0&&<aside role="region" aria-label="Yürüyüş güvenlik uyarıları" style={{position:"absolute",top:72,left:12,right:12,zIndex:45,maxHeight:190,overflowY:"auto",padding:"10px 14px",borderRadius:14,background:"#7f1d1d",color:"white",boxShadow:"0 8px 28px #0005"}}><strong>Yürüyüş güvenlik uyarıları · Dokunarak kapatın</strong>{safetyAlerts.slice(0,4).map(alert=><button type="button" key={alert.id} disabled={Boolean(acknowledgingAlertId)} aria-label={`${alert.kind==="sos"?`SOS, ${alert.name} yardım istiyor`:`${alert.name} rotadan ${Math.round(alert.distanceM||0)} metre saptı`} · Alarmı onaylayıp kapat`} onClick={()=>void acknowledgeSafetyAlert(alert)} style={{display:"block",width:"100%",marginTop:6,padding:"9px 10px",border:"1px solid #ffffff55",borderRadius:9,background:acknowledgingAlertId===alert.id?"#ffffff22":"#ffffff12",color:"white",textAlign:"left",fontSize:14,fontWeight:700,cursor:acknowledgingAlertId?"wait":"pointer",opacity:acknowledgingAlertId&&acknowledgingAlertId!==alert.id?0.65:1}}>{alert.kind==="sos"?`SOS · ${alert.name} yardım istiyor`:`${alert.name} rotadan ${Math.round(alert.distanceM||0)} m saptı`}<small style={{display:"block",marginTop:3,fontSize:10,fontWeight:500}}>{acknowledgingAlertId===alert.id?"Alarm kapatılıyor…":"Onayla ve kapat"}</small></button>)}</aside>}
    <div className="map-zoom-controls" role="group" aria-label="Harita yakınlaştırma kontrolleri"><button onClick={()=>changeMapZoom(.25)} disabled={mapZoom>=2.5} aria-label="Haritayı yakınlaştır" title="Yakınlaştır"><span>＋</span></button><button onClick={()=>changeMapZoom(-.25)} disabled={mapZoom<=1} aria-label="Haritayı uzaklaştır" title="Uzaklaştır"><span>−</span></button><button onClick={centerMap} aria-label="Konumuma merkezle" title="Konumuma dön"><span>⌾</span></button><small>{Math.round(mapZoom*100)}%</small></div>
    <div className="map-layer-control live-layer-dropdown" onKeyDown={event=>{if(event.key==="Escape")setLiveLayerMenuOpen(false)}}><button type="button" aria-expanded={liveLayerMenuOpen} aria-controls="live-layer-options" onClick={()=>setLiveLayerMenuOpen(open=>!open)}>{language==="en"?(mapLayer==="satellite"?"Satellite":mapLayer==="terrain"?"Terrain":"Map"):mapLayers.find(layer=>layer.id===mapLayer)?.label}</button>{liveLayerMenuOpen&&<div id="live-layer-options" className="live-layer-options" role="group" aria-label={language==="en"?"Map layers":"Harita katmanları"}>{mapLayers.map(layer=><button key={layer.id} type="button" aria-pressed={mapLayer===layer.id} onClick={()=>{chooseMapLayer(layer.id);setLiveLayerMenuOpen(false)}}>{language==="en"?(layer.id==="standard"?"Map":layer.id==="satellite"?"Satellite":"Terrain"):layer.label}</button>)}<button type="button" className="offline-layer-option" onClick={()=>{setLiveLayerMenuOpen(false);void liveOfflineDownload.start(liveEvent?.routePoints&&liveEvent.routePoints.length>1?liveEvent.routePoints:liveMapPoints)}}>{liveOfflineDownload.progress?(language==="en"?"Downloading…":"İndiriliyor…"):(language==="en"?"Offline":"Çevrimdışı")}</button></div>}</div>
    <div className="map-zoom-content">{routePhotosVisible&&photosForMap.map(photo=><button key={photo.id} className="route-photo-marker" style={{left:`${photo.x}%`,top:`${photo.y}%`}} onClick={()=>setSelectedRoutePhoto(photo)} aria-label={`${photo.routeName} rota fotoğrafı`}><img src={photo.dataUrl} alt=""/><span>▣</span></button>)}</div>
    {active&&<><button type="button" className={`route-camera-button ${photoSaving?"saving":""}`} onClick={openRouteCamera} disabled={photoSaving} aria-label={language==="en"?"Take a route photo":"Rotada fotoğraf çek"}><span>▣</span><small>{photoSaving?"…":language==="en"?"PHOTO":"FOTO"}</small></button><input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="route-camera-input" onChange={event=>void captureRoutePhoto(event.currentTarget.files?.[0])}/></>}
    {liveEvent?.name&&<div className="route-name">{liveEvent.name}</div>}
    {liveRouteStartUrl&&<a className="live-start-directions" href={liveRouteStartUrl} target="_blank" rel="noopener noreferrer">⌖ {language==="en"?"Go to start":"Başlangıç noktasına git"}</a>}
    <div className="map-metrics" aria-label={language==="en"?"Live walk statistics":"Canlı yürüyüş bilgileri"}><div><strong>{elapsedTime}</strong><small>{language==="en"?"Duration":"Süre"}</small></div><div><strong>{liveDistance}</strong><small>{language==="en"?"Distance":"Mesafe"}</small></div><div title={language==="en"?"Based on distance, total ascent and ascent per kilometre":"Mesafe, toplam tırmanış ve km başına tırmanışa göre"}><strong>{liveDifficultyLabel}</strong><small>{language==="en"?"Difficulty":"Zorluk"}</small></div><div><strong>{(liveStats?.stepCount||0).toLocaleString(language==="en"?"en-US":"tr-TR")}</strong><small>{language==="en"?"Estimated steps":"Tahmini adım"}</small></div><div><strong>↑ {Math.round(liveStats?.elevationGainM||0)} m</strong><small>{language==="en"?"Ascent":"Yükselme"}</small></div>{guideView&&<><div><strong>{liveEvent?approvedEventParticipants(liveEvent).length+eventStaffCount(liveEvent):0} {language==="en"?"people":"kişi"}</strong><small>{language==="en"?"Group total":"Toplam grup"}</small></div></>}</div>
    {guideView&&<>

      <aside className="guide-settings" aria-label="Rehber canlı takip ayarları">
        <section className="compact-guide-control"><button className="compact-guide-toggle" onClick={()=>{setOffRouteSettingsOpen(value=>!value);setDataSendSettingsOpen(false)}} aria-expanded={offRouteSettingsOpen}><span>⌁</span><span><small>PARKUR DIŞI</small><strong>{offRouteLimit} m</strong></span><b>{offRouteSettingsOpen?"×":"›"}</b></button>{offRouteSettingsOpen&&<div className="compact-guide-options"><p>Bu mesafe aşılınca alarm verilir.</p><div>{LIVE_INTERVAL_CHOICES.map(value=><button key={value} disabled={!canChangeOffRouteLimit} className={offRouteLimit===value?"selected":""} onClick={()=>chooseOffRouteLimit(value)}>{value}</button>)}</div>{!canChangeOffRouteLimit&&<small>Yalnızca ana rehber değiştirebilir.</small>}</div>}</section>
        <section className="compact-guide-control"><button className="compact-guide-toggle" onClick={()=>{setDataSendSettingsOpen(value=>!value);setOffRouteSettingsOpen(false)}} aria-expanded={dataSendSettingsOpen}><span>↻</span><span><small>VERİ GÖNDERİMİ</small><strong>{dataSendInterval} sn</strong></span><b>{dataSendSettingsOpen?"×":"›"}</b></button>{dataSendSettingsOpen&&<div className="compact-guide-options"><p>Konum ve yürüyüş verileri bu aralıkla gönderilir.</p><div>{LIVE_INTERVAL_CHOICES.map(value=><button key={value} disabled={!canChangeOffRouteLimit} className={dataSendInterval===value?"selected":""} onClick={()=>chooseDataSendInterval(value)}>{value}</button>)}</div>{!canChangeOffRouteLimit&&<small>Yalnızca ana rehber değiştirebilir.</small>}</div>}</section>
      </aside>
    </>}
    {atRouteStart&&hasLiveRoute&&!soloWalk&&<div className="route-start-cluster-note">● Grup başlangıç noktasında</div>}
    {guideView?(canManageLive?<button className={`map-action compact ${active?"end":""}`} disabled={!active&&!eventIsToday} onClick={active?onEnd:beginLiveRoute}>{active?"Rotayı sonlandır":eventIsToday?(liveEvent?.routePoints&&liveEvent.routePoints.length>1?"Rotayı başlat":"Yeni rotayı kaydet"):"Etkinlik günü açılır"}</button>:<div className="preview-safe-note">{active?"Artçı navigasyonu açık · Oluşan rotayı takip edin":"Artçı görünümü · Rotayı yalnızca ana rehber başlatabilir"}</div>):soloWalk?<button className={`map-action compact ${active?"end":""}`} onClick={active?onEnd:onStartSolo}>{active?"Rotayı sonlandır":"Yürüyüşü başlat"}</button>:<div className="participant-live"><button type="button" className={`sos ${active?"active":"inactive"} ${sosHolding?"holding":""} ${sosSent?"sent":""}`} disabled={!active||sosSending} aria-pressed={sosHolding} aria-label={active?"SOS göndermek için 3 saniye basılı tutun":"Rehber rotayı başlattığında etkinleşir"} title={active?"SOS için 3 saniye basılı tut":"Rehber rotayı başlattığında etkinleşir"} onPointerDown={event=>{event.preventDefault();beginSosHold()}} onPointerUp={cancelSosHold} onPointerLeave={cancelSosHold} onPointerCancel={cancelSosHold} onBlur={cancelSosHold} onKeyDown={event=>{if((event.key===" "||event.key==="Enter")&&!event.repeat){event.preventDefault();beginSosHold()}}} onKeyUp={event=>{if(event.key===" "||event.key==="Enter")cancelSosHold()}} onContextMenu={event=>event.preventDefault()}>{sosSending?"Gönderiliyor…":sosSent?"İletildi":sosHolding?"Basılı tutun…":"SOS"}</button></div>}
    {selectedPerson&&<section className="live-person-card" role="status" aria-live="polite"><span className="live-person-avatar">{selectedPerson.photo?<img src={selectedPerson.photo} alt=""/>:initials(selectedPerson.name)}</span><div><strong>{selectedPerson.name}</strong><small>{selectedPerson.role}</small></div><button onClick={()=>setSelectedPerson(null)} aria-label="Kişi bilgisini kapat">×</button></section>}
    {selectedRoutePhoto&&<div className="modal-back route-photo-modal-back"><section className="modal route-photo-modal"><button className="route-photo-close" onClick={()=>setSelectedRoutePhoto(null)} aria-label="Fotoğrafı kapat">×</button><img src={selectedRoutePhoto.dataUrl} alt={`${selectedRoutePhoto.routeName} rota fotoğrafı`}/><div className="route-photo-meta"><p className="eyebrow">ROTA FOTOĞRAFI</p><h2>{selectedRoutePhoto.routeName}</h2><div><span><small>Koordinat</small><strong>{selectedRoutePhoto.latitude.toFixed(5)}, {selectedRoutePhoto.longitude.toFixed(5)}</strong></span><span><small>GPS doğruluğu</small><strong>±{selectedRoutePhoto.accuracy} m</strong></span><span><small>Yükseklik</small><strong>{selectedRoutePhoto.altitude===null?"—":`${selectedRoutePhoto.altitude} m`}</strong></span><span><small>Çekim zamanı</small><strong>{new Intl.DateTimeFormat(language==="en"?"en-US":"tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(selectedRoutePhoto.capturedAt))}</strong></span></div><p className={`photo-sync ${selectedRoutePhoto.syncStatus}`}>{selectedRoutePhoto.syncStatus==="synced"?"✓ Rota arşivine gönderildi":"⌛ Cihazda bekliyor · Bağlantı gelince gönderilecek"}</p><button className="danger-link" onClick={()=>deleteRoutePhoto(selectedRoutePhoto)}>Fotoğrafı sil</button></div></section></div>}
    <OfflineRouteProgressBadge progress={liveOfflineDownload.progress} language={language} onCancel={liveOfflineDownload.cancel}/>
  </div>
}

function SaveRouteModal({stats,eventName,onCancel,onSaved}:{stats:LiveWalkStats|null;eventName?:string;onCancel:()=>void;onSaved:()=>void}) { const [name,setName]=useState(eventName?`${eventName} Rotası`:"Yeni yürüyüş rotası"); const [routeType,setRouteType]=useState<RouteType>("Tek yön"); const [saving,setSaving]=useState(false); const [error,setError]=useState(""); const distanceKm=Number((stats?.distanceKm||0).toFixed(2));const durationSeconds=Math.max(stats?.durationSeconds||0,stats?.startedAt?Math.floor((Date.now()-stats.startedAt)/1000):0);const save=async()=>{setSaving(true);setError("");try{const response=await apiFetch("/api/routes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({routeKey:stats?.eventId?"walk-report:"+stats.eventId:undefined,routeMode:"recorded",status:"completed",activity:"walk",name,routeType,completedAt:new Date().toISOString(),distanceKm,durationSeconds,movingDurationSeconds:stats?.movingDurationSeconds||0,elevationGainM:stats?.elevationGainM||0,minElevationM:stats?.minElevationM||0,maxElevationM:stats?.maxElevationM||0,averageSpeedKmh:stats?.averageSpeedKmh||0,maxSpeedKmh:stats?.maxSpeedKmh||0,guideName:currentProfileName(),points:(stats?.points||[]).map(point=>[point.lon,point.lat,point.ele]),elevationProfile:stats?.elevationProfile||[],stepCount:stats?.stepCount||estimateSteps(distanceKm)})});if(!response.ok)throw new Error();onSaved()}catch{setError("Parkur kaydedilemedi. Bağlantıyı kontrol edip yeniden deneyin.")}finally{setSaving(false)}};return <div className="modal-back"><div className="modal save-route-modal"><div className="modal-icon">⌁</div><h2>Parkuru kaydet</h2><p>Gerçekleşen harita, GPS noktaları, adım, irtifa, hız ve süre bilgileri kulübün parkur arşivinde saklanacak.</p><label>Parkur adı<input value={name} onChange={e=>setName(e.target.value)} /></label><div className="save-route-direction"><strong>Parkur yönü</strong><div><button className={routeType==="Tek yön"?"selected":""} onClick={()=>setRouteType("Tek yön")}>→ Tek yön</button><button className={routeType==="Gidiş-dönüş"?"selected":""} onClick={()=>setRouteType("Gidiş-dönüş")}>↔ Gidiş–dönüş</button></div></div><div className="saved-route-summary"><span><b>{distanceKm.toLocaleString("tr-TR",{minimumFractionDigits:1,maximumFractionDigits:2})} km</b><small>Mesafe</small></span><span><b>{(stats?.stepCount||estimateSteps(distanceKm)).toLocaleString("tr-TR")}</b><small>Tahmini adım</small></span><span><b>{formatDuration(durationSeconds)}</b><small>Toplam süre</small></span><span><b>{(stats?.averageSpeedKmh||0).toLocaleString("tr-TR",{maximumFractionDigits:1})} km/sa</b><small>Ort. hız</small></span><span><b>↑ {Math.round(stats?.elevationGainM||0)} m</b><small>İrtifa</small></span></div>{error&&<small className="route-save-error">{error}</small>}<button className="primary" disabled={saving||!name.trim()} onClick={save}>{saving?"Kaydediliyor…":"Harita ve istatistiklerle kaydet"}</button><button className="cancel" onClick={onCancel}>Şimdi kaydetme</button></div></div> }

function RouteArchive({onClose,onUse}:{onClose:()=>void;onUse:(route:SavedRoute)=>void}) {
  const [routes,setRoutes]=useState<SavedRoute[]>([]);
  const [loading,setLoading]=useState(true);
  const [query,setQuery]=useState("");
  const [selectedRoute,setSelectedRoute]=useState<SavedRoute|null>(null);
  useEffect(()=>{apiFetch("/api/routes").then(async r=>r.ok?await r.json():[]).then(value=>setRoutes(Array.isArray(value)?value:[])).catch(()=>setRoutes([])).finally(()=>setLoading(false))},[]);
  const dateFormatter=new Intl.DateTimeFormat("tr-TR",{dateStyle:"long"});
  const normalizedQuery=query.trim().toLocaleLowerCase("tr-TR");
  const availableRoutes=routes.filter(route=>route.status!=="draft"&&route.status!=="deleted");
  const filteredRoutes=availableRoutes.filter(route=>route.name.toLocaleLowerCase("tr-TR").includes(normalizedQuery));
  return <div className="modal-back route-archive-backdrop"><section className="route-archive"><header><div><p className="eyebrow">YENİ ETKİNLİK · ROTA SEÇİMİ</p><h2>Parkur Arşivi</h2></div><button className="route-archive-close" onClick={onClose} aria-label="Parkur arşivini kapat">×</button></header><div className="archive-search"><div className="archive-search-heading"><span aria-hidden="true">⌕</span><div><strong>Parkur ara</strong><small>Kayıtlı parkurlarınız arasından seçim yapın</small></div></div><label><span aria-hidden="true">⌕</span><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Parkur adıyla ara" aria-label="Parkur adına göre ara" disabled={loading} />{query&&<button type="button" onClick={()=>setQuery("")} aria-label="Aramayı temizle">×</button>}</label><small className="archive-search-result">{loading?"Parkurlar yükleniyor…":normalizedQuery?`${filteredRoutes.length} parkur bulundu`:`${availableRoutes.length} kayıtlı parkur`}</small></div>{loading?<p className="archive-empty">Parkurlar yükleniyor…</p>:availableRoutes.length===0?<p className="archive-empty">Henüz kaydedilmiş parkur yok.</p>:filteredRoutes.length===0?<div className="archive-empty"><strong>Bu isimde kayıtlı parkur bulunamadı.</strong><button type="button" onClick={()=>setQuery("")}>Aramayı temizle</button></div>:<div className="archive-list">{filteredRoutes.map(route=><article key={route.id}><span>⌁</span><div><strong>{route.name}</strong><small>{dateFormatter.format(new Date(route.completedAt))} · {route.guideName}</small><p>{route.distanceKm.toLocaleString("tr-TR")} km · {formatDuration(route.durationSeconds)} · ↑ {route.elevationGainM} m · {route.routeType||"Tek yön"}</p></div><div className="archive-actions"><button className="details" onClick={()=>setSelectedRoute(route)}>Harita ve istatistik</button><button onClick={()=>onUse(route)}>Bu parkuru kullan</button></div></article>)}</div>}{selectedRoute&&<SavedRouteDetails route={selectedRoute} onClose={()=>setSelectedRoute(null)} onUse={()=>onUse(selectedRoute)}/>}</section></div>
}

function formatDuration(seconds:number){const hours=Math.floor(seconds/3600);const minutes=Math.round((seconds%3600)/60);return `${hours} sa ${minutes} dk`}
function formatDurationForLanguage(seconds:number,language:Language){if(language!=="en")return formatDuration(seconds);const hours=Math.floor(seconds/3600);const minutes=Math.round((seconds%3600)/60);return `${hours} h ${minutes} min`}
function estimateSteps(distanceKm:number){return Math.max(0,Math.round(distanceKm*1300/10)*10)}
function routeSteps(route:Pick<SavedRoute,"distanceKm"|"stepCount">){return route.stepCount||estimateSteps(route.distanceKm)}
type ReportStat={key:"distance"|"steps"|"duration"|"elevation"|"averageSpeed";value:string;unit:string;label:string;text:string};
function walkReportStats(report:Pick<WalkReportData,"distanceKm"|"stepCount"|"durationSeconds"|"elevationGainM"|"averageSpeedKmh"|"stepSource">,language:Language,progress=1):ReportStat[]{
  const tr=language!=="en",locale=tr?"tr-TR":"en-US",ratio=Math.max(0,Math.min(1,Number.isFinite(progress)?progress:0));
  const steps=Math.round(routeSteps(report)*ratio);
  const distance=report.distanceKm*ratio;
  const duration=formatDurationForLanguage(Math.round(report.durationSeconds*ratio),language);
  const elevation=Math.round(report.elevationGainM*ratio);
  const averageSpeed=report.averageSpeedKmh.toLocaleString(locale,{maximumFractionDigits:1});
  const entry=(key:ReportStat["key"],value:string,unit:string,label:string):ReportStat=>({key,value,unit,label,text:unit?`${value} ${unit}`:value});
  return [
    entry("distance",distance.toLocaleString(locale,{maximumFractionDigits:2}),"km",tr?"MESAFE":"DISTANCE"),
    entry("steps",steps.toLocaleString(locale),tr?"adım":"steps",tr?(report.stepSource==="device"?"ADIM":"TAHMİNİ ADIM"):(report.stepSource==="device"?"STEPS":"EST. STEPS")),
    entry("duration",duration,"",tr?"TOPLAM SÜRE":"TOTAL TIME"),
    entry("elevation",`↑ ${elevation}`,"m",tr?"YÜKSELME":"ELEVATION"),
    entry("averageSpeed",averageSpeed,tr?"km/sa":"km/h",tr?"ORT. HIZ":"AVG. SPEED"),
  ];
}
function walkReportStatTexts(report:Parameters<typeof walkReportStats>[0],language:Language,progress=1){return walkReportStats(report,language,progress).map(stat=>stat.text)}
function savedRouteMapPoints(route:Pick<SavedRoute,"points">):RoutePoint[]{return (route.points||[]).map(point=>({lon:Number(point[0]),lat:Number(point[1]),...(typeof point[2]==="number"&&Number.isFinite(point[2])?{ele:point[2]}:{})})).filter(point=>Number.isFinite(point.lat)&&Number.isFinite(point.lon)&&Math.abs(point.lat)<=90&&Math.abs(point.lon)<=180)}
function formatEventDuration(minutes:number){const hours=Math.floor(minutes/60);const remainder=minutes%60;return remainder?`${hours} sa ${remainder} dk`:`${hours} saat`}
function sortClubEventsByDate(events:ManagedEvent[],referenceTime=Date.now()){
  const startOfToday=new Date(referenceTime);startOfToday.setHours(0,0,0,0);
  const eventTime=(event:ManagedEvent)=>{
    const time=/^\d{2}:\d{2}$/.test(event.time||"")?event.time:"00:00";
    const value=new Date(`${event.rawDate}T${time}:00`).getTime();
    return Number.isNaN(value)?Number.POSITIVE_INFINITY:value;
  };
  return [...events].sort((first,second)=>{
    const firstTime=eventTime(first);const secondTime=eventTime(second);
    const firstPast=firstTime<startOfToday.getTime();const secondPast=secondTime<startOfToday.getTime();
    if(firstPast!==secondPast)return firstPast?1:-1;
    return firstPast?secondTime-firstTime:firstTime-secondTime;
  });
}
function sortParticipantEventsByDate(events:ParticipantEvent[]){
  const eventTime=(event:ParticipantEvent)=>{
    const time=/^\d{2}:\d{2}$/.test(event.startTime||"")?event.startTime:"00:00";
    const value=new Date(`${event.rawDate}T${time}:00`).getTime();
    return Number.isNaN(value)?Number.POSITIVE_INFINITY:value;
  };
  return [...events].sort((first,second)=>{
    const firstDeclined=first.attendance==="not-joining";
    const secondDeclined=second.attendance==="not-joining";
    if(firstDeclined!==secondDeclined)return firstDeclined?1:-1;
    return eventTime(first)-eventTime(second);
  });
}
function eventTimeRange(event:ManagedEvent){
  const date=event.rawDate;
  const time=/^\d{2}:\d{2}$/.test(event.time||"")?event.time:"00:00";
  const start=new Date(`${date}T${time}:00`).getTime();
  if(!date||Number.isNaN(start))return null;
  return {start,end:start+Math.max(1,event.durationMinutes||0)*60_000};
}
function eventsOverlap(first:ManagedEvent,second:ManagedEvent){
  const a=eventTimeRange(first); const b=eventTimeRange(second);
  if(!a||!b)return Boolean(first.rawDate&&first.rawDate===second.rawDate);
  return a.start<b.end&&b.start<a.end;
}
function savedRouteMapLayer(route:SavedRoute):MapLayer{
  const metadata=route.metadata&&typeof route.metadata==="object"?route.metadata as Record<string,unknown>:{};
  const candidates:unknown[]=[metadata.mapLayer,(route as SavedRoute&{mapLayer?:unknown}).mapLayer];
  try{const layers=JSON.parse(appStorage.getItem("connecttrail-route-map-layers")||"{}") as Record<string,unknown>;if(route.routeKey&&layers[route.routeKey])candidates.push(layers[route.routeKey]);if(layers[String(route.id)])candidates.push(layers[String(route.id)])}catch{}
  const value=candidates.find(item=>item==="map"||item==="standard"||item==="satellite"||item==="terrain");
  if(value==="terrain")return "terrain";
  if(value==="satellite")return "satellite";
  if(value==="map"||value==="standard")return "standard";
  return "satellite";
}
function savedRouteReportForDetails(route:SavedRoute):WalkReportData{
  const mapPoints=savedRouteMapPoints(route);
  const elevation=personalRouteElevation(mapPoints)||personalRouteElevation((route.elevationProfile||[]).map(ele=>({lon:0,lat:0,ele})));
  let participantPhoto=route.participantPhoto||"";
  let participantGender:ProfileGender=normalizeProfileGender(route.participantGender)||"male";
  let participantName=route.participantName||"";
  try{
    const stored=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}") as {name?:unknown;photo?:unknown;gender?:unknown};
    const currentName=String(stored.name||"").trim()||currentProfileName();
    if(!participantName&&currentName)participantName=currentName;
    if((!route.participantName||route.participantName===currentName)&&currentName)participantName=participantName||currentName;
    if((!route.participantPhoto||route.participantName===currentName)&&typeof stored.photo==="string"&&stored.photo)participantPhoto=stored.photo;
    const storedGender=normalizeProfileGender(stored.gender);
    if(storedGender&&(!route.participantName||route.participantName===currentName))participantGender=storedGender;
  }catch{}
  if(!participantName)participantName=currentProfileName()||"Katılımcı";
  const distanceKm=route.distanceKm||personalRouteDistance(mapPoints);
  const durationSeconds=Math.max(1,route.durationSeconds||route.movingDurationSeconds||60);
  const averageSpeedKmh=route.averageSpeedKmh||Number((distanceKm/Math.max(durationSeconds/3600,1/60)).toFixed(1));
  const elevationProfile=route.elevationProfile?.length?route.elevationProfile:mapPoints.map(point=>point.ele).filter((value):value is number=>typeof value==="number");
  return {...route,clubName:route.clubName||"",sweepName:route.sweepName||"",participantName,participantPhoto,participantGender,guideName:route.guideName||participantName,points:mapPoints.map(point=>[point.lon,point.lat,...(typeof point.ele==="number"?[point.ele]:[])]),elevationProfile,distanceKm,durationSeconds,movingDurationSeconds:route.movingDurationSeconds||durationSeconds,elevationGainM:route.elevationGainM||elevation?.gain||0,minElevationM:route.minElevationM||elevation?.min||0,maxElevationM:route.maxElevationM||elevation?.max||0,averageSpeedKmh,maxSpeedKmh:route.maxSpeedKmh||averageSpeedKmh,stepCount:route.activity==="bike"?0:(route.stepCount??estimateSteps(distanceKm)),stepSource:route.stepSource||"estimated"};
}
async function saveSavedRouteReportImage(route:SavedRoute,language:Language,notify:(message:string)=>void){
  const tr=language!=="en";
  const report=savedRouteReportForDetails(route);
  const mapPoints=savedRouteMapPoints(report);
  if(mapPoints.length<2){notify(tr?"Rapor görseli için rota koordinatı bulunamadı":"No route coordinates for the report image");return}
  notify(tr?"Rapor görseli hazırlanıyor…":"Preparing report image…");
  try{
    const canvas=document.createElement("canvas");canvas.width=1080;canvas.height=1920;const ctx=canvas.getContext("2d");if(!ctx)return;
    const map=await createReportMap(mapPoints);ctx.drawImage(map.canvas,0,0);
    const gender=reportGenderFor(report);
    let avatar:HTMLImageElement|null=null;if(report.participantPhoto){try{avatar=new Image();avatar.crossOrigin="anonymous";avatar.src=report.participantPhoto;await avatar.decode()}catch{avatar=null}}
    const figure=await loadActivityFigure(report.activity||"walk",gender);
    const stats=walkReportStatTexts(report,language);
    drawReportOverlay(ctx,report.name,stats,report.activity||"walk",gender,figure,avatar,report.participantName);
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/png",.95));
    if(!blob){notify(tr?"Rapor görseli oluşturulamadı":"Report image could not be created");return}
    const file=new File([blob],`${report.name.replace(/\s+/g,"-").toLocaleLowerCase("tr")}-rapor.png`,{type:"image/png"});
    if(navigator.share&&navigator.canShare?.({files:[file]})){try{await navigator.share({files:[file],title:report.name,text:`ConnectTrail · ${report.name}`});return}catch(error){if((error as Error).name==="AbortError")return}}
    downloadConnectTrailFile(file);notify(tr?"Rapor görseli indirildi":"Report image downloaded");
  }catch{notify(tr?"Rapor görseli oluşturulamadı":"Report image could not be created")}
}
function SavedRouteDetails({route,onClose,onUse,onSave,participantReport=false}:{route:SavedRoute;onClose:()=>void;onUse?:()=>void;onSave?:()=>void;participantReport?:boolean}){
  const [aerialOpen,setAerialOpen]=useState(false);
  const [reportNotice,setReportNotice]=useState("");
  const [reportSaving,setReportSaving]=useState(false);
  const noticeTimerRef=useRef<number|undefined>(undefined);
  useEffect(()=>()=>window.clearTimeout(noticeTimerRef.current),[]);
  const detailLanguage:Language=appStorage.getItem("patikayolcusu-language")==="en"?"en":"tr";
  const tr=detailLanguage!=="en";
  const notifyLocal=(message:string)=>{setReportNotice(message);window.clearTimeout(noticeTimerRef.current);noticeTimerRef.current=window.setTimeout(()=>setReportNotice(""),3200)};
  const mapPoints=savedRouteMapPoints(route);
  const detailReport=participantReport?savedRouteReportForDetails(route):null;
  return <div className={`saved-route-detail ${participantReport?"participant-route-report":""}`}>
    <div className="saved-detail-head route-name-only"><h3>{route.name}</h3>{!participantReport&&<button onClick={onClose}>×</button>}</div>
    {mapPoints.length>1?<div className="saved-route-real-map"><RealRouteMap points={mapPoints} reportFit={participantReport} layer={savedRouteMapLayer(route)}/></div>:<div className="saved-map"><div className="event-contours"/><svg viewBox="0 0 100 70" preserveAspectRatio="none"><path d="M8 59 C17 52,19 39,31 42 S42 28,52 32 S67 25,72 15 S84 13,92 7"/></svg><span className="route-pin start">Başlangıç</span><span className="route-pin finish">{route.routeType==="Gidiş-dönüş"?"Başlangıca dönüş":"Bitiş"}</span></div>}
    <table className="saved-route-stats-table"><tbody><tr><th>Aktivite</th><td>{routeActivityIcon[route.activity||"walk"]} {route.activity==="bike"?"Bisiklet":route.activity==="run"?"Koşu":"Yürüyüş"}</td></tr><tr><th>Mesafe</th><td>{route.distanceKm.toLocaleString("tr-TR")} km</td></tr><tr><th>Adım</th><td>{route.activity==="bike"?"—":routeSteps(route).toLocaleString("tr-TR")}</td></tr><tr><th>Hareket süresi</th><td>{formatDuration(route.movingDurationSeconds||route.durationSeconds)}</td></tr><tr><th>Ortalama hız</th><td>{(route.averageSpeedKmh||0).toLocaleString("tr-TR")} km/sa</td></tr><tr><th>İrtifa kazanımı</th><td>{route.elevationProfile?.length?`↑ ${Math.round(route.elevationGainM||0)} m`:"Yükseklik verisi yok"}</td></tr><tr><th>Zorluk</th><td>{savedRouteDifficulty(route)}</td></tr><tr><th>Yön</th><td>{route.routeType||"Tek yön"}</td></tr></tbody></table>
    {(onSave||onUse||participantReport)&&<div className="saved-route-detail-actions">{mapPoints.length>1&&<a href={routeStartDirectionsUrl(mapPoints[0])} target="_blank" rel="noopener noreferrer">⌖ Başlangıç noktasına git</a>}{onSave&&<button onClick={onSave}>⇧ GPX kaydet / gönder</button>}{participantReport&&<button type="button" onClick={()=>setAerialOpen(true)}>▣ {tr?"Kuşbakışı video":"Aerial video"}</button>}{participantReport&&<button type="button" disabled={reportSaving} onClick={()=>{if(reportSaving)return;setReportSaving(true);void saveSavedRouteReportImage(route,detailLanguage,notifyLocal).finally(()=>setReportSaving(false))}}>⇩ {reportSaving?(tr?"Hazırlanıyor…":"Preparing…"):(tr?"Resim raporu":"Image report")}</button>}{onUse&&<button className="primary" onClick={onUse}>Bu parkuru etkinliğe yükle</button>}</div>}
    {participantReport&&<button type="button" className="participant-route-report-close" onClick={onClose}>Kapat</button>}
    {reportNotice&&<small className="participant-route-report-notice" role="status">{reportNotice}</small>}
    {aerialOpen&&detailReport&&createPortal(<AerialRouteReplay report={detailReport} language={detailLanguage} notify={notifyLocal} onClose={()=>setAerialOpen(false)}/>,document.body)}
  </div>
}

function HealthForm({eventId,eventName,participantName,notify,onSaved,onCancel}:{eventId:number;eventName:string;participantName:string;notify:(s:string)=>void;onSaved:()=>void;onCancel:()=>void}) {
  const key=`patikayolcusu-health:${eventName}:${participantName}`;
  const [hasCondition,setHasCondition]=useState<boolean|null>(null);
  const [conditions,setConditions]=useState<string[]>([]); const [allergies,setAllergies]=useState<string[]>([]);
  const [fields,setFields]=useState({conditionNote:"",allergyNote:"",medicine:"",medicineLocation:"",emergencyInstruction:"",emergencyContact:""});
  const [consentProcess,setConsentProcess]=useState(false); const [consentShare,setConsentShare]=useState(false);
  useEffect(()=>{const previous=document.body.style.overflow;document.body.style.overflow="hidden";const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==="Escape")onCancel()};window.addEventListener("keydown",closeOnEscape);return()=>{document.body.style.overflow=previous;window.removeEventListener("keydown",closeOnEscape)}},[onCancel]);
  useEffect(()=>{let active=true;const apply=(saved:HealthInfo)=>{setHasCondition(saved.hasCondition);setConditions(Array.isArray(saved.conditions)?saved.conditions:[]);setAllergies(Array.isArray(saved.allergies)?saved.allergies:[]);setFields({conditionNote:saved.conditionNote||"",allergyNote:saved.allergyNote||"",medicine:saved.medicine||"",medicineLocation:saved.medicineLocation||"",emergencyInstruction:saved.emergencyInstruction||"",emergencyContact:saved.emergencyContact||""});setConsentProcess(Boolean(saved.consentProcess));setConsentShare(Boolean(saved.consentShare))};try{appStorage.removeItem(key)}catch{}if(eventId>0){void apiFetch(`/api/health-info?eventId=${eventId}`,{cache:"no-store"}).then(async response=>{if(!response.ok)return;const data=await response.json() as {health?:HealthInfo|null};if(!active)return;if(data.health)apply(data.health)}).catch(()=>{})}return()=>{active=false}},[key,eventId]);
  const toggle=(list:string[],value:string,setter:(next:string[])=>void)=>setter(list.includes(value)?list.filter(x=>x!==value):[...list,value]);
  const save=async()=>{if(hasCondition===null){notify("Lütfen sağlık durumu için Yok veya Var seçin");return}if(hasCondition&&!consentProcess){notify("Sağlık bilgisini kaydetmek için işleme izni gerekli");return}const info:HealthInfo={eventName,participantName,hasCondition,conditions:hasCondition?conditions:[],conditionNote:hasCondition?fields.conditionNote:"",allergies:hasCondition?allergies:[],allergyNote:hasCondition?fields.allergyNote:"",medicine:hasCondition?fields.medicine:"",medicineLocation:hasCondition?fields.medicineLocation:"",emergencyInstruction:hasCondition?fields.emergencyInstruction:"",emergencyContact:fields.emergencyContact,consentProcess:hasCondition?consentProcess:false,consentShare:hasCondition?consentShare:false,updatedAt:new Date().toISOString()};try{const response=await apiFetch("/api/health-info",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({eventId,health:info})});if(!response.ok){const data=await response.json().catch(()=>({})) as {error?:string};throw new Error(data.error||"Sağlık bilgisi sunucuya kaydedilemedi")}const existingConsents=readUserPreference("consents")||{};await persistUserPreference("consents",{...existingConsents,health:hasCondition&&consentProcess});notify(hasCondition?"Sağlık ve acil durum bilgilerin güvenli şekilde kaydedildi":"Sağlık durumu Yok olarak kaydedildi");onSaved()}catch(error){notify(error instanceof Error?error.message:"Sağlık bilgisi kaydedilemedi · Bağlantıyı kontrol edin")}};
  const conditionOptions=["Kalp / dolaşım","Astım / solunum","Diyabet","Epilepsi","Tansiyon","Hareket kısıtlılığı"];
  const allergyOptions=["İlaç","Gıda","Arı / böcek"];
  return createPortal(<div className="health-modal-backdrop" role="presentation"><div className="modal health-form-modal" role="dialog" aria-modal="true" aria-labelledby="health-form-title"><div className="modal-icon">✚</div><h2 id="health-form-title">Sağlık ve Acil Durum Bilgileri</h2><p>Katılım başvurusunu tamamlamak için bilgilerini kaydet. Bu bilgiler normal katılımcı listesinde ve PDF&apos;de gösterilmez.</p><div className="health-choice"><button type="button" className={hasCondition===false?"selected":""} onClick={()=>setHasCondition(false)}>Yok</button><button type="button" className={hasCondition===true?"selected":""} onClick={()=>setHasCondition(true)}>Var</button></div>{hasCondition&&<div className="health-fields"><fieldset><legend>Bilinen sağlık durumu</legend><div className="health-chips">{conditionOptions.map(x=><button type="button" key={x} className={conditions.includes(x)?"selected":""} onClick={()=>toggle(conditions,x,setConditions)}>{x}</button>)}</div><input placeholder="Diğer — kısa açıklama" value={fields.conditionNote} onChange={e=>setFields({...fields,conditionNote:e.target.value})}/></fieldset><fieldset><legend>Alerji</legend><div className="health-chips">{allergyOptions.map(x=><button type="button" key={x} className={allergies.includes(x)?"selected":""} onClick={()=>toggle(allergies,x,setAllergies)}>{x}</button>)}</div><input placeholder="Diğer alerji" value={fields.allergyNote} onChange={e=>setFields({...fields,allergyNote:e.target.value})}/></fieldset><input placeholder="Acil durumda kullanılan ilaç" value={fields.medicine} onChange={e=>setFields({...fields,medicine:e.target.value})}/><input placeholder="İlacın bulunduğu yer" value={fields.medicineLocation} onChange={e=>setFields({...fields,medicineLocation:e.target.value})}/><textarea placeholder="Acil durumda yapılması gereken kısa bilgi" value={fields.emergencyInstruction} onChange={e=>setFields({...fields,emergencyInstruction:e.target.value})}/></div>}<input className="health-contact" placeholder="Acil durumda aranacak kişi ve telefon" value={fields.emergencyContact} onChange={e=>setFields({...fields,emergencyContact:e.target.value})}/>{hasCondition&&<div className="health-consents"><label><input type="checkbox" checked={consentProcess} onChange={e=>setConsentProcess(e.target.checked)}/><span>Sağlık bilgilerimin yürüyüş güvenliği amacıyla işlenmesine izin veriyorum.</span></label><label><input type="checkbox" checked={consentShare} onChange={e=>setConsentShare(e.target.checked)}/><span>Acil durumda sağlık görevlileriyle paylaşılmasına izin veriyorum.</span></label></div>}<div className="health-actions"><button type="button" className="cancel" onClick={onCancel}>Şimdi değil</button><button type="button" className="primary" onClick={save}>Kaydet ve kapat</button></div></div></div>,document.body)
}

type EventWeather={temperatureMin:number;temperatureMax:number;wind:number;rain:number;code:number;updatedAt:string};
function ParticipantEventWeather({event,language}:{event:ParticipantEvent;language:Language}){
  const [weather,setWeather]=useState<EventWeather|null>(null);
  const [status,setStatus]=useState<"loading"|"ready"|"unavailable"|"error">("loading");
  const point=event.routePoints?.[0];
  const region=event.title.replace(/\s+(Rotası|Parkuru)$/i,"");
  useEffect(()=>{
    const eventDate=new Date(`${event.rawDate}T12:00:00`);
    const today=new Date(); today.setHours(0,0,0,0);
    const days=Math.ceil((eventDate.getTime()-today.getTime())/86_400_000);
    if(!event.rawDate||Number.isNaN(eventDate.getTime())||days<0||days>7){setWeather(null);setStatus("unavailable");return}
    const controller=new AbortController();
    const latitude=point?.lat??40.95; const longitude=point?.lon??29.49;
    setStatus("loading");
    apiFetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max&timezone=auto&start_date=${event.rawDate}&end_date=${event.rawDate}`,{signal:controller.signal})
      .then(response=>{if(!response.ok)throw new Error("weather");return response.json()})
      .then(data=>{if(!data.daily?.time?.length)throw new Error("weather");setWeather({code:Number(data.daily.weather_code[0]),temperatureMax:Number(data.daily.temperature_2m_max[0]),temperatureMin:Number(data.daily.temperature_2m_min[0]),rain:Number(data.daily.precipitation_probability_max[0]),wind:Number(data.daily.wind_speed_10m_max[0]),updatedAt:new Date().toISOString()});setStatus("ready")})
      .catch(error=>{if(error?.name!=="AbortError")setStatus("error")});
    return()=>controller.abort();
  },[event.rawDate,point?.lat,point?.lon]);
  const icon=weather?(weather.code>=95?"⛈":weather.code>=80?"🌦":weather.code>=61?"🌧":weather.code>=45?"🌫":weather.code>=2?"⛅":"☀️"):"☁️";
  const warning=weather&&(weather.rain>=60||weather.wind>=40);
  return <section className={`participant-weather-card ${warning?"weather-warning":""}`} aria-live="polite"><header><span className="weather-main-icon">{icon}</span><div><small>{language==="en"?"EVENT AREA WEATHER":"ETKİNLİK BÖLGESİ HAVA DURUMU"}</small><strong>{region}</strong></div>{status==="ready"&&<i>{language==="en"?"Forecast":"Tahmin"}</i>}</header>{status==="loading"?<p>{language==="en"?"Loading the regional forecast…":"Bölgesel hava tahmini yükleniyor…"}</p>:status==="unavailable"?<p>{language==="en"?"The forecast will appear automatically seven days before the event.":"Hava tahmini etkinliğe 7 gün kala otomatik olarak gösterilecek."}</p>:status==="error"?<p>{language==="en"?"The weather service is temporarily unavailable.":"Hava durumu servisine şu anda ulaşılamıyor."}</p>:weather&&<><div className="participant-weather-values"><span><small>🌡️ {language==="en"?"Temperature":"Sıcaklık"}</small><strong>{Math.round(weather.temperatureMin)}° / {Math.round(weather.temperatureMax)}°</strong></span><span><small>🌬️ {language==="en"?"Wind":"Rüzgâr"}</small><strong>{Math.round(weather.wind)} km/sa</strong></span><span><small>🌧️ {language==="en"?"Precipitation":"Yağış"}</small><strong>%{Math.round(weather.rain)}</strong></span></div><footer><span>{warning?(language==="en"?"⚠ Check conditions before setting out":"⚠ Yola çıkmadan önce koşulları kontrol edin"):(language==="en"?"Forecast for the event date":"Etkinlik gününe ait tahmin")}</span><small>{new Intl.DateTimeFormat(language==="en"?"en-US":"tr-TR",{hour:"2-digit",minute:"2-digit"}).format(new Date(weather.updatedAt))}</small></footer></>}</section>
}

function MeetingPointBanner({point,time}:{point?:string;time?:string}){
  return <section className="meeting-point-banner"><span aria-hidden="true">⌖</span><div><small>BULUŞMA NOKTASI</small><strong>{point||"Henüz belirtilmedi"}</strong>{time&&<p>Buluşma saati: {time}</p>}</div></section>;
}

function participantEventFromManaged(event:ManagedEvent,userId?:string):ParticipantEvent{
  const responses=event.responses||[];
  return {id:event.id,title:event.name,date:String(event.date||event.rawDate||"" ).replace(" 2026",""),rawDate:event.rawDate||"",point:event.point||"",difficulty:calculateRouteDifficulty(event.routeDistanceKm||0,personalRouteElevation(event.routePoints||[])?.gain||0,"walk"),distance:event.routeDistanceKm?`${event.routeDistanceKm.toLocaleString("tr-TR",{maximumFractionDigits:1})} km`:"—",spots:approvedEventParticipants({...event,responses}).length>=Number(event.capacity)?"Kontenjan dolu":"Başvurular açık",routeType:event.routeType||"Tek yön",routePoints:event.routePoints||[],routeDistanceKm:event.routeDistanceKm||0,durationMinutes:event.durationMinutes||0,startTime:event.time||"08:30",capacity:event.capacity||"0",feeAmount:Math.max(0,Number(event.feeAmount)||0),feePayment:"Etkinlik sonunda elden",photos:event.photos||[],coverPhotoId:event.coverPhotoId,attendance:responses.find(response=>response.name===currentProfileName())?.status as Attendance|undefined,approved:Boolean(responses.find(response=>response.name===currentProfileName()&&response.status==="joining")?.approved),staffRole:eventStaffRole(event,currentProfileName(),userId)||undefined};
}

function Events({notify,language,onOpenLive,onOpenNotifications,userId,initialEvent,onInitialEventConsumed}:{notify:(s:string)=>void;language:Language;onOpenLive:(eventId:number,preview?:ParticipantEvent)=>void;onOpenNotifications:()=>void;userId?:string;initialEvent?:ManagedEvent|null;onInitialEventConsumed?:()=>void}) {
  const clubName=useClubName();
  const [selected, setSelected] = useState<string | null>(initialEvent?.name||null);
  const [selectedEventId,setSelectedEventId]=useState<number|null>(initialEvent?.id??null);
  const selectedEventIdRef=useRef<number|null>(initialEvent?.id??null);
  const [attendance, setAttendance] = useState<Attendance | null>(null);
  const [participantEvents,setParticipantEvents]=useState<ParticipantEvent[]>(()=>initialEvent?[participantEventFromManaged(initialEvent,userId)]:[]);
  const [openingReferencedEvent,setOpeningReferencedEvent]=useState(()=>!initialEvent&&Boolean(appStorage.getItem("patikayolcusu-open-event-ref")||appStorage.getItem("patikayolcusu-open-event")));
  const [healthOpen,setHealthOpen]=useState(false);
  const [attendanceConflict,setAttendanceConflict]=useState<string|null>(null);
  const [attendanceSaving,setAttendanceSaving]=useState(false);
  const [notificationEventState,setNotificationEventState]=useState<NotificationEventState|null>(null);
  const onInitialEventConsumedRef=useRef(onInitialEventConsumed);
  onInitialEventConsumedRef.current=onInitialEventConsumed;
  useEffect(()=>{selectedEventIdRef.current=selectedEventId;if(initialEvent?.id!==undefined)onInitialEventConsumedRef.current?.()},[selectedEventId,initialEvent?.id]);
  const resolveSelectedEvent=()=>resolveParticipantEvent(participantEvents,selectedEventId,selected);
  const resolveSelectedEventRef=useRef(resolveSelectedEvent);
  resolveSelectedEventRef.current=resolveSelectedEvent;
  const refreshPublishedEvents=(forceEventId?:number)=>{
    try{
      const managed:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
      const today=istanbulToday(new Date());
      const published=managed.filter(event=>event.published&&!event.cancelledAt&&(!event.rawDate||event.rawDate>=today||event.id===selectedEventIdRef.current||event.id===forceEventId)).map(event=>participantEventFromManaged(event,userId));
      setParticipantEvents(published);
      if((selectedEventIdRef.current!==null&&!published.some(event=>event.id===selectedEventIdRef.current))||(selectedEventIdRef.current===null&&selected&&!published.some(event=>event.title===selected))){setSelected(null);setSelectedEventId(null)}
    }catch{setParticipantEvents([])}
  };
  const refreshPublishedEventsRef=useRef(refreshPublishedEvents);
  refreshPublishedEventsRef.current=refreshPublishedEvents;
  const loadSharedEvents=async()=>{try{const response=await apiFetch("/api/events",{cache:"no-store"});if(!response.ok)return;const remote=await response.json() as ManagedEvent[];if(!Array.isArray(remote))return;let mine:Array<{eventId:number;status:Attendance;approved?:number}>=[];try{const ownResponse=await apiFetch("/api/events?scope=mine",{cache:"no-store"});if(ownResponse.ok)mine=await ownResponse.json()}catch{}const stored=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]") as ManagedEvent[];const local=Array.isArray(stored)?stored.map(event=>({...event,responses:Array.isArray(event.responses)?event.responses:[]})):[];const merged=remote.map(event=>{const own=mine.find(row=>Number(row.eventId)===event.id);const localEvent=local.find(item=>item.id===event.id);const localResponse=localEvent?.responses.find(item=>item.name===currentProfileName());return preserveLocalEventCompletion({...event,responses:own?[{name:currentProfileName(),status:own.status,approved:Boolean(own.approved)}]:localResponse?[localResponse]:[]},localEvent)});appStorage.setItem("patikayolcusu-events",JSON.stringify(merged));window.dispatchEvent(new Event("patikayolcusu-events-updated"))}catch{}};
  useEffect(()=>{const refresh=()=>{refreshPublishedEventsRef.current();if(document.visibilityState==="visible")void loadSharedEvents()};refresh();const refreshLocal=()=>refreshPublishedEventsRef.current();window.addEventListener("patikayolcusu-events-updated",refreshLocal);window.addEventListener("storage",refreshLocal);window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);const timer=window.setInterval(refresh,30_000);return()=>{window.clearInterval(timer);window.removeEventListener("patikayolcusu-events-updated",refreshLocal);window.removeEventListener("storage",refreshLocal);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh)}},[]);
  useEffect(()=>{
    const rawRef=appStorage.getItem("patikayolcusu-open-event-ref");
    const legacyName=appStorage.getItem("patikayolcusu-open-event");
    if(!rawRef&&!legacyName)return;
    let eventId:number|undefined;let eventName=legacyName||"Etkinlik";
    try{if(rawRef){const parsed=JSON.parse(rawRef) as {eventId?:number;eventName?:string};eventId=parsed.eventId;eventName=parsed.eventName||eventName}}catch{}
    appStorage.removeItem("patikayolcusu-open-event-ref");appStorage.removeItem("patikayolcusu-open-event");
    let active=true;
    const openEvent=async()=>{
      let local:ManagedEvent[]=[];
      try{local=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]")}catch{}
      let event:ManagedEvent|undefined;let remoteLoaded=false;
      try{
        const response=await apiFetch("/api/events",{cache:"no-store"});
        if(response.ok){
          const remote=await response.json() as ManagedEvent[];
          if(Array.isArray(remote)){
            let mine:Array<{eventId:number;status:Attendance;approved?:number}>=[];
            try{const ownResponse=await apiFetch("/api/events?scope=mine",{cache:"no-store"});if(ownResponse.ok)mine=await ownResponse.json()}catch{}
            const merged=remote.map(item=>{const own=mine.find(row=>Number(row.eventId)===item.id);const localEvent=local.find(row=>row.id===item.id);const localResponse=localEvent?.responses?.find(row=>row.name===currentProfileName());return preserveLocalEventCompletion({...item,responses:own?[{name:currentProfileName(),status:own.status,approved:Boolean(own.approved)}]:localResponse?[localResponse]:[]},localEvent)});
            if(active){appStorage.setItem("patikayolcusu-events",JSON.stringify(merged));window.dispatchEvent(new Event("patikayolcusu-events-updated"))}
            remoteLoaded=true;
            event=remote.find(item=>eventId!==undefined&&item.id===eventId)||remote.find(item=>item.name===eventName);
          }
        }
      }catch{}
      if(!remoteLoaded)event ||= local.find(item=>eventId!==undefined&&item.id===eventId)||local.find(item=>item.name===eventName);
      if(!active)return;
      if(!event)setNotificationEventState({status:"deleted",name:eventName});
      else if(event.cancelledAt)setNotificationEventState({status:"cancelled",name:event.name,event});
      else if(event.completedAt)setNotificationEventState({status:"archived",name:event.name,event});
      else if(event.published){selectedEventIdRef.current=event.id;refreshPublishedEventsRef.current(event.id);setSelected(event.name);setSelectedEventId(event.id);setAttendance(null);setNotificationEventState(null)}
      else setNotificationEventState({status:"deleted",name:event.name});
      setOpeningReferencedEvent(false);
    };
    void openEvent();
    return()=>{active=false};
  },[userId]);
  useEffect(()=>{
    setAttendanceConflict(null);
    if(!selected){setAttendance(null);return}
    const selectedEvent=resolveSelectedEventRef.current();
    const saved=(selectedEvent?appStorage.getItem(`attendance-event-${selectedEvent.id}`):null) as Attendance|null;
    const legacySaved=appStorage.getItem(`attendance-${selected}`) as Attendance|null;
    const managedAttendance=selectedEvent?.attendance||null;
    setAttendance(managedAttendance||saved||legacySaved);
  },[selected,selectedEventId,participantEvents]);
  const choose = async(value: Attendance, label: string, healthCompleted=false) => {
    if(!selected||attendanceSaving)return;
    try{
      const stored=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]") as ManagedEvent[];
      const managed=Array.isArray(stored)?stored.map(item=>({...item,responses:Array.isArray(item.responses)?item.responses:[]})):[];
      const selectedParticipantEvent=resolveSelectedEventRef.current();
      const event=managed.find(event=>event.id===selectedParticipantEvent?.id&&event.published&&!event.cancelledAt&&!event.completedAt);
      if(!event){setSelected(null);setSelectedEventId(null);notify("Bu etkinlik henüz yayında değil · Başvuru yapılamaz");return}
      const participantName=currentProfileName();
      const assignedRole=eventStaffRole(event,participantName,userId);
      if(assignedRole){notify(`${event.name} · ${assignedRoleMessage(assignedRole,language)} · Katılım seçimi gerekmez`);return}
      const currentResponse=event.responses.find(response=>response.name===participantName);
      const capacityFull=approvedEventParticipants(event).length>=Number(event.capacity);
      if(value==="joining"&&capacityFull&&currentResponse?.status!=="joining"){notify("Etkinlik kontenjanı dolu · Yeni katılım kapatıldı");return}
      if(value==="joining"){
        const conflict=managed.find(item=>item.id!==event.id&&item.published&&!item.cancelledAt&&!item.completedAt&&item.responses.some(response=>response.name===participantName&&response.status==="joining")&&eventsOverlap(event,item));
        if(conflict){
          const message=`“${conflict.name}” etkinliğiyle tarih ve saat çakışıyor. İki etkinliğe aynı anda Katılıyorum diyemezsiniz.`;
          setAttendanceConflict(message); notify("Etkinlik saatleri çakışıyor · Katılım kaydedilmedi"); return;
        }
        const localHealthRaw=appStorage.getItem(`patikayolcusu-health:${event.name}:${participantName}`);
        let healthSaved=Boolean(localHealthRaw);
        if(!healthCompleted&&currentResponse?.status!=="joining"){
          if(healthSaved){
            try{const probe=await apiFetch(`/api/health-info?eventId=${event.id}`,{cache:"no-store"});if(probe.ok){const probeData=await probe.json() as {health?:unknown};if(!probeData.health&&localHealthRaw){const parsedHealth=JSON.parse(localHealthRaw);await apiFetch("/api/health-info",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({eventId:event.id,health:parsedHealth})})}}}catch{/* Yerel kayıt korunur; sonraki denemede eşitlenir. */}
          }else{
            try{const healthResponse=await apiFetch(`/api/health-info?eventId=${event.id}`,{cache:"no-store"});if(healthResponse.ok){const healthData=await healthResponse.json() as {health?:unknown};if(healthData.health)healthSaved=true}}catch{/* Form açılarak sunucuya kayıt denenir. */}
            if(healthSaved){setHealthOpen(false);await choose("joining","Katılıyorum",true);return}
            setHealthOpen(true);return
          }
        }
      }
      setAttendanceConflict(null);
      setHealthOpen(false);
      setAttendanceSaving(true);
      let response:Response;
      try{
        response=await apiFetch("/api/events",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"response",eventId:event.id,status:value,name:participantName})});
      }catch{
        notify("Katılım yanıtı sunucuya ulaştırılamadı · Bağlantınızı kontrol edip yeniden deneyin");
        return;
      }
      if(!response.ok){
        let detail="";
        try{const body=await response.json() as {error?:string;message?:string};detail=body.error||body.message||""}catch{}
        notify(detail?`Katılım kaydedilemedi · ${detail}`:`Katılım kaydedilemedi · Sunucu ${response.status} yanıtı verdi`);
        return;
      }
      const savedResponse=await response.json().catch(()=>null) as {approved?:boolean}|null;
      const exists=event.responses.some(response=>response.name===participantName);
      const approvalRetained=value==="joining"&&Boolean(savedResponse?.approved);
      const nextResponses=exists?event.responses.map(response=>response.name===participantName?{...response,status:value,approved:approvalRetained}:response):[...event.responses,{name:participantName,status:value,approved:false}];
      appStorage.setItem("patikayolcusu-events",JSON.stringify(managed.map(item=>item.id===event.id?{...item,responses:nextResponses}:item)));
      appStorage.setItem(`attendance-event-${event.id}`,value);
      appStorage.removeItem(`attendance-${selected}`);
      window.dispatchEvent(new Event("patikayolcusu-events-updated"));
      setAttendance(value);
      const englishLabel=value==="joining"?"I’m joining":value==="not-joining"?"I’m not joining":"Maybe";
      notify(language==="en"?`Your “${englishLabel}” response was sent to the club.`:value==="joining"?(approvalRetained?"Katılımınız onaylı · Rehber yürüyüşü başlatınca Canlı ekranı açılır":"Katılım yanıtınız kulübe ulaştı · Rehber onayı bekleniyor"): `${label} yanıtınız kulübe iletildi`);
    }catch{notify("Etkinlik yayın durumu doğrulanamadı · Lütfen tekrar deneyin");return}
    finally{setAttendanceSaving(false)}
  };

  const cancelHealthEntry=()=>{
    if(!selected){setHealthOpen(false);return}
    try{
      const participantName=currentProfileName();
      const managed:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");
      const selectedEvent=resolveSelectedEventRef.current();
      const next=managed.map(event=>event.id===selectedEvent?.id?{...event,responses:(Array.isArray(event.responses)?event.responses:[]).filter(response=>response.name!==participantName)}:event);
      appStorage.setItem("patikayolcusu-events",JSON.stringify(next));
      if(selectedEvent)appStorage.removeItem(`attendance-event-${selectedEvent.id}`);
      appStorage.removeItem(`attendance-${selected}`);
      window.dispatchEvent(new Event("patikayolcusu-events-updated"));
    }catch{/* Yarım başvuru görünümü yine de temizlenir. */}
    setAttendance(null);
    setHealthOpen(false);
    notify("Sağlık formu kaydedilmedi · Katılım başvurusu oluşturulmadı");
  };

  if(openingReferencedEvent||(selected&&!resolveSelectedEventRef.current()))return <div className="page event-detail event-opening-state" role="status" aria-live="polite"><div className="notification-empty"><span>⌖</span><h2>Etkinlik açılıyor…</h2></div></div>;
  if(notificationEventState){
    const record=notificationEventState.event;
    const archived=notificationEventState.status==="archived";
    const recordPoints=safeRoutePoints(record?.routePoints);
    const recordDistanceKm=Number(record?.routeDistanceKm)>0?Number(record?.routeDistanceKm):routeDistance(recordPoints);
    const recordDate=record?.rawDate?new Intl.DateTimeFormat("tr-TR",{dateStyle:"long"}).format(new Date(`${record.rawDate}T12:00:00`)):record?.date||"";
    const recordFee=Math.max(0,Number(record?.feeAmount)||0);
    return <div className="page event-detail participant-event-detail notification-event-result">
      <button className="detail-back" onClick={()=>setNotificationEventState(null)}>‹ Etkinliklere dön</button>
      {record? <>
        {record.photos?.length? <ParticipantEventPhotoSlider eventName={record.name} photos={record.photos} coverPhotoId={record.coverPhotoId}/>:null}
        <div className={`detail-map-hero ${recordPoints.length>1?"has-real-map":""}`}>
          {recordPoints.length>1?<RealRouteMap points={recordPoints}/>:<><div className="event-contours"/><div className="detail-map-empty">Rota haritası arşiv kaydında bulunmuyor</div></>}
          <div className="detail-map-copy"><span>{archived?"ARŞİV KAYDI":"ETKİNLİK KAYDI"}</span><h1>{record.name}</h1><p>{recordDate} · {record.time||"Saat belirtilmedi"}</p></div>
        </div>
        <section className={`attendance-card ${archived?"":"attendance-conflict"}`} role="status"><p className="eyebrow">{archived?"ARŞİV KAYDI":"ETKİNLİK DURUMU"}</p><h2>{archived?record.name:"Etkinlik iptal edildi"}</h2><p className="muted">{archived?`${recordDate} tarihli etkinliğin tamamlanmış ayrıntıları.`:`“${record.name}” etkinliği iptal edildi. İptal nedeni: ${record.cancellationReason||"Belirtilmedi"}.`}</p></section>
        <div className="detail-facts">
          <div><strong>{recordDistanceKm>0?`${recordDistanceKm.toLocaleString("tr-TR",{maximumFractionDigits:1})} km`:"Mesafe kaydı yok"}</strong><small>Mesafe</small></div>
          <div><strong>{record.routeType||"Tek yön"}</strong><small>Rota tipi</small></div>
          <div><strong>{formatEventDuration(Math.max(0,Number(record.durationMinutes)||0))}</strong><small>Yürüyüş süresi</small></div>
          <div><strong>{record.time||"—"}</strong><small>Başlangıç saati</small></div>
          <div><strong>{record.capacity||"—"} + {eventStaffCount(record)} görevli</strong><small>Kontenjan</small></div>
          <div><strong>{recordFee?`${recordFee.toLocaleString("tr-TR")} ₺ / kişi`:"Ücretsiz"}</strong><small>Katılım ücreti</small></div>
          <div><strong>{record.leadGuide||"Atanmamış"}</strong><small>Ana rehber</small></div>
          <div><strong>{record.sweepGuide||"Atanmamış"}</strong><small>Artçı</small></div>
        </div>
        {recordFee>0?<section className="participant-fee-banner paid"><span>₺</span><div><small>ETKİNLİK KATILIM ÜCRETİ</small><strong>{recordFee.toLocaleString("tr-TR")} ₺ / kişi</strong><p>Ödeme etkinlik sonunda kulübe elden yapılır.</p></div></section>:null}
        <MeetingPointBanner point={record.point} time={record.time}/>
      </>:<div className="notification-empty"><span>⌁</span><h2>Bu etkinlik artık yayında değil</h2><p>“{notificationEventState.name}” kaydı kaldırılmış veya artık erişime açık değil.</p></div>}
    </div>
  }
  const selectedEvent=resolveSelectedEventRef.current();
  if (selected&&selectedEvent) return <div className="page event-detail participant-event-detail">
    <button className="detail-back" onClick={() => {setSelected(null);setSelectedEventId(null)}}>‹ Etkinliklere dön</button>
    {selectedEvent.photos.length>0&&<ParticipantEventPhotoSlider eventName={selected} photos={selectedEvent.photos} coverPhotoId={selectedEvent.coverPhotoId}/>} 
    <div className={`detail-map-hero ${selectedEvent.routePoints&&selectedEvent.routePoints.length>1?"has-real-map":""}`}>{selectedEvent.routePoints&&selectedEvent.routePoints.length>1?<RealRouteMap points={selectedEvent.routePoints}/>:<><div className="event-contours"/><svg viewBox="0 0 100 70" preserveAspectRatio="none" aria-hidden="true"><path d="M7 60 C17 52,19 39,31 42 S42 28,52 32 S67 25,72 15 S84 13,93 7"/></svg><span className="route-pin start">Başlangıç</span><span className="route-pin finish">{selectedEvent.routeType==="Gidiş-dönüş"?"Başlangıca dönüş":"Bitiş"}</span></>}<div className="detail-map-copy"><span>{selectedEvent.date.toLocaleUpperCase("tr-TR")}</span><h1>{selected}</h1><p>{clubName}</p></div><button className="detail-map-badge detail-map-open" onClick={()=>onOpenLive(selectedEvent.id,selectedEvent)}><b>⌖ {language==="en"?"Open live route map":"Canlı rota haritasını aç"}</b><small>{language==="en"?(englishText[selectedEvent.routeType]||selectedEvent.routeType):selectedEvent.routeType} · {selectedEvent.distance}</small></button></div>
    <ParticipantEventWeather event={selectedEvent} language={language}/>
    <div className="detail-facts"><div><strong>{selectedEvent.distance}</strong><small>Mesafe</small></div><div><strong>{selectedEvent.difficulty}</strong><small>Zorluk</small></div><div><strong>{selectedEvent.routeType}</strong><small>Rota tipi</small></div><div><strong>{formatEventDuration(selectedEvent.durationMinutes)}</strong><small>Ort. toplam süre</small></div><div><strong>{selectedEvent.startTime}</strong><small>Başlangıç</small></div><div><strong>{selectedEvent.capacity} + 2</strong><small>Katılımcı + görevli</small></div></div>
    <section className={`participant-fee-banner ${selectedEvent.feeAmount?"paid":"free"}`}><span>₺</span><div><small>ETKİNLİK KATILIM ÜCRETİ</small><strong>{selectedEvent.feeAmount?`${selectedEvent.feeAmount.toLocaleString("tr-TR")} ₺ / kişi`:"Ücretsiz"}</strong><p>{selectedEvent.feeAmount?"Ödeme etkinlik sonunda kulübe elden yapılır. Uygulama içinden ödeme alınmaz.":"Bu etkinlik için katılım ücreti alınmıyor."}</p></div></section>
    <MeetingPointBanner point={selectedEvent.point} time={selectedEvent.startTime}/>
    {selectedEvent.staffRole?<section className="attendance-card staff-assignment-card" role="status"><p className="eyebrow">ETKİNLİK GÖREVİN</p><h2>{assignedRoleMessage(selectedEvent.staffRole,language)}</h2><p className="muted">Görevli olduğunuz için ayrıca katılım seçimi yapmanız gerekmez ve {selectedEvent.capacity} kişilik katılımcı kontenjanına dahil edilmezsiniz.</p><div className="attendance-note attendance-approved">✓ Görevli katılımınız otomatik olarak kesinleştirildi</div></section>:<section className="attendance-card"><p className="eyebrow">KATILIM DURUMUN</p><h2>Bu etkinliğe katılacak mısın?</h2><p className="muted">{selectedEvent.spots==="Kontenjan dolu"?"Kontenjan dolu. Yeni katılım seçimi kapatıldı.":"Seçimini etkinlik gününe kadar değiştirebilirsin."}</p>
      <div className="attendance-tabs" role="group" aria-label="Katılım durumu">
        <button disabled={attendanceSaving||(selectedEvent.spots==="Kontenjan dolu"&&attendance!=="joining")} className={attendance === "joining" ? "joining selected" : "joining"} onClick={() => choose("joining", "Katılıyorum")}><b>✓</b><span>{attendanceSaving?"Kaydediliyor…":selectedEvent.spots==="Kontenjan dolu"&&attendance!=="joining"?"Kontenjan dolu":"Katılıyorum"}</span></button>
        <button disabled={attendanceSaving} className={attendance === "not-joining" ? "not-joining selected" : "not-joining"} onClick={() => choose("not-joining", "Katılmıyorum")}><b>×</b><span>Katılmıyorum</span></button>
        <button disabled={attendanceSaving} className={attendance === "thinking" ? "thinking selected" : "thinking"} onClick={() => choose("thinking", "Düşünüyorum")}><b>…</b><span>Düşünüyorum</span></button>
      </div>
      {attendanceConflict&&<div className="attendance-conflict" role="alert"><b>⚠ Katılım çakışması</b><span>{attendanceConflict}</span><small>Önce diğer etkinlikteki yanıtınızı değiştirebilirsiniz.</small></div>}
      {attendance === "joining" && (selectedEvent.approved
        ? <div className="attendance-note attendance-approved" role="status">✓ Katılımın onaylandı</div>
        : <div className="attendance-note attendance-waiting">⌛ Katılım onayı bekliyor</div>)}
      {attendance && attendance !== "joining" && <div className="attendance-note">✓ Yanıtın kaydedildi ve kulübe iletildi.</div>}
    </section>}
    {healthOpen&&<HealthForm eventId={selectedEventId||0} eventName={selected} participantName={currentProfileName()} notify={notify} onSaved={()=>{setHealthOpen(false);choose("joining","Katılıyorum",true)}} onCancel={cancelHealthEntry}/>} 
    <section className="event-description"><h3>Etkinlik hakkında</h3><p>Etkinliğin kayıtlı rota ve buluşma bilgilerini kontrol edin.</p></section>
  </div>;

  return <div className="page participant-events-page"><div className="page-intro"><div><h1>Yaklaşan yürüyüşler</h1><p className="participant-events-lead">Rotaları haritada incele, ayrıntıları gör ve katılım durumunu bildir.</p></div></div>
    <div className="event-list large">{participantEvents.length>0?sortParticipantEventsByDate(participantEvents).map(event=><EventCard key={event.id} title={event.title} meta={`${event.date} · ${event.difficulty} · ${event.distance} · ${event.feeAmount?`${event.feeAmount.toLocaleString("tr-TR")} ₺`:"Ücretsiz"}`} spots={event.spots} attendance={event.attendance} approved={event.approved} staffRole={event.staffRole} routePoints={event.routePoints} distanceKm={event.routeDistanceKm} onClick={()=>{setSelected(event.title);setSelectedEventId(event.id);setAttendance(null)}}/>):<div className="notification-empty"><span>♧</span><h2>Henüz yayında etkinlik yok</h2><p>Yönetici bir etkinliği yayınladığında burada görünecek ve başvuru yapabileceksin.</p></div>}</div>
    <ParticipantHomeUnreadNotifications language={language} onOpenNotifications={onOpenNotifications}/>
  </div>
}


function ParticipantHomeUnreadNotifications({language,onOpenNotifications}:{language:Language;onOpenNotifications:()=>void}) {
  const [announcements,setAnnouncements]=useState<Announcement[]>([]);
  const [readIds,setReadIds]=useState<Array<number|string>>([]);
  useEffect(()=>{
    let active=true;
    const refresh=async()=>{
      let local:Announcement[]=[];let remote:Announcement[]=[];
      try{local=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]")}catch{}
      try{const response=await apiFetch("/api/club-data",{cache:"no-store"});if(response.ok){const data=await response.json() as {announcements?:Announcement[]};if(Array.isArray(data.announcements))remote=data.announcements}}catch{}
      if(!active)return;
      const merged=mergeAnnouncements(local.filter(item=>!item.recipientName||item.recipientName===currentProfileName()),remote);
      setAnnouncements(merged);
      if(JSON.stringify(merged)!==JSON.stringify(local))try{appStorage.setItem("patikayolcusu-announcements",JSON.stringify(merged))}catch{}
      try{setReadIds(JSON.parse(appStorage.getItem("patikayolcusu-read-announcements")||"[]"))}catch{setReadIds([])}
    };
    void refresh();
    window.addEventListener("patikayolcusu-announcements-updated",refresh);
    window.addEventListener("storage",refresh);
    return()=>{active=false;window.removeEventListener("patikayolcusu-announcements-updated",refresh);window.removeEventListener("storage",refresh)};
  },[]);
  const unread=announcements.filter(item=>!readIds.includes(item.id));
  if(!unread.length)return null;
  const en=language==="en";
  const formatDate=(value:string)=>{const date=new Date(value);return Number.isNaN(date.getTime())?"":new Intl.DateTimeFormat(en?"en-US":"tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(date)};
  return <section className="participant-home-unread" aria-label={en?"Unread notifications":"Okunmamış bildirimler"}>
    <header><div><p className="eyebrow">{en?"NEW NOTIFICATIONS":"YENİ BİLDİRİMLER"}</p><h2>{en?"Unread notifications":"Okunmamış bildirimler"}<span>{unread.length}</span></h2></div><button type="button" onClick={onOpenNotifications}>{en?"All notifications":"Tüm bildirimler"} ›</button></header>
    <div className="participant-home-unread-list">{unread.map(item=><article key={item.id}><span className="notification-symbol">{item.kind==="assignment"?"♧":item.kind==="approval"?"✓":"✉"}</span><div><strong>{item.title}</strong><p>{item.message}</p><small>{formatDate(item.sentAt)}</small></div><i>Yeni</i></article>)}</div>
  </section>;
}

function ParticipantHomeEventCard({event,language,organizingClubName,organizingClubImage,onOpen}:{event:ManagedEvent;language:Language;organizingClubName:string;organizingClubImage:string;onOpen:()=>void}) {
  const en=language==="en";
  const cover=event.photos?.find(photo=>photo.id===event.coverPhotoId)?.url||event.photos?.[0]?.url;
  const dateLabel=new Intl.DateTimeFormat(en?"en-US":"tr-TR",{day:"numeric",month:"long"}).format(new Date(`${event.rawDate}T12:00:00`));
  return <button type="button" className="participant-dashboard-event" onClick={onOpen} style={cover?{"--event-cover":`url("${cover}")`} as React.CSSProperties:undefined}>{event.routePoints&&event.routePoints.length>1?<span className="participant-dashboard-event-art has-route" aria-hidden="true"><RealRouteMap points={event.routePoints} interactive={false} showAttribution={false}/></span>:<span className="participant-dashboard-event-art" aria-hidden="true"><svg viewBox="0 0 640 220" preserveAspectRatio="xMidYMid slice"><path d="M0 170 145 58l91 88L380 25l120 119 88-80 52 48v108H0Z" fill="#8dbd9c"/><path d="m0 189 126-84 111 82 132-90 118 73 79-55 74 57v48H0Z" fill="#326b55"/><path d="M205 220c55-58 29-76 94-81 51-5 62-30 104-71" fill="none" stroke="#fff2d6" strokeWidth="8" strokeLinecap="round"/><circle cx="302" cy="137" r="9" fill="#f07436" stroke="white" strokeWidth="4"/><path d="M32 175 50 139l17 36m-22-12h28M554 170l18-39 19 39m-31-15h25" stroke="#174c3a" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round"/></svg></span>}<span className="participant-dashboard-event-copy"><span className="participant-dashboard-event-organizer">{organizingClubImage?<img src={organizingClubImage} alt=""/>:<span className="participant-dashboard-event-organizer-fallback" aria-hidden="true">♧</span>}<strong>{organizingClubName.trim()||(en?"Hiking club":"Yürüyüş kulübü")}</strong></span><span className="participant-dashboard-event-date"><b>{dateLabel}</b><i>{event.time}</i></span><strong>{event.name}</strong><small>{[event.point,event.routeDistanceKm?`${event.routeDistanceKm.toLocaleString(en?"en-US":"tr-TR",{maximumFractionDigits:1})} km`:""].filter(Boolean).join(" · ")||(en?"View event details":"Etkinlik ayrıntılarını görüntüle")}</small><span className="participant-dashboard-event-link">{en?"View event":"Etkinliği incele"}<b>›</b></span></span></button>;
}

function ParticipantHome({language,participantName,organizingClubName,organizingClubImage,onStartWalk,onOpenEvents,onOpenNotifications,onOpenRouteArchive,onOpenEvent}:{language:Language;participantName:string;organizingClubName:string;organizingClubImage:string;onStartWalk:()=>void;onOpenEvents:()=>void;onOpenNotifications:()=>void;onOpenRouteArchive:()=>void;onOpenEvent:(event:ManagedEvent)=>void}) {
  const en=language==="en";
  const [profile,setProfile]=useState({name:participantName,photo:""});
  const [events,setEvents]=useState<ManagedEvent[]>([]);
  const [savedRouteCount,setSavedRouteCount]=useState(0);
  useEffect(()=>{
    let active=true;
    const readLocal=()=>{
      try{const value=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}");setProfile({name:String(value.name||participantName),photo:String(value.photo||"")})}catch{setProfile({name:participantName,photo:""})}
      try{const plans=JSON.parse(appStorage.getItem(personalRouteStorageKey)||"[]") as PersonalRoutePlan[];const reports=JSON.parse(appStorage.getItem("patikayolcusu-participant-routes")||"[]") as SavedRoute[];setSavedRouteCount(new Set([...plans.filter(item=>String(item.status)!=="deleted").map(item=>item.id),...reports.filter(item=>String(item.status)!=="deleted").map(item=>item.id)]).size)}catch{setSavedRouteCount(0)}
      try{setEvents(JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]"))}catch{setEvents([])}
    };
    const refresh=async()=>{readLocal();try{const response=await apiFetch("/api/events",{cache:"no-store"});if(!response.ok)return;const remote=await response.json() as ManagedEvent[];if(!active||!Array.isArray(remote))return;let mine:Array<{eventId:number;status:Attendance;approved?:number}>=[];try{const ownResponse=await apiFetch("/api/events?scope=mine",{cache:"no-store"});if(ownResponse.ok)mine=await ownResponse.json()}catch{}let stored:ManagedEvent[]=[];try{const parsed=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");if(Array.isArray(parsed))stored=parsed}catch{}const selfName=currentProfileName();const merged=remote.map(event=>{const own=mine.find(row=>Number(row.eventId)===event.id);const localEvent=stored.find(item=>item.id===event.id);const localResponse=(localEvent?.responses||[]).find(response=>response.name===selfName);return preserveLocalEventCompletion({...event,responses:own?[{name:selfName,status:own.status,approved:Boolean(own.approved)}]:localResponse?[localResponse]:[]},localEvent)});appStorage.setItem("patikayolcusu-events",JSON.stringify(merged));if(active)setEvents(merged)}catch{/* Yerel etkinlikler çevrimdışı da gösterilir. */}};
    const refreshVisible=()=>{if(document.visibilityState==="visible")void refresh()};
    void refresh();window.addEventListener("patikayolcusu-events-updated",readLocal);window.addEventListener("storage",readLocal);window.addEventListener("connecttrail-personal-routes-updated",readLocal);window.addEventListener("focus",refreshVisible);document.addEventListener("visibilitychange",refreshVisible);const timer=window.setInterval(refreshVisible,30_000);
    return()=>{active=false;window.clearInterval(timer);window.removeEventListener("patikayolcusu-events-updated",readLocal);window.removeEventListener("storage",readLocal);window.removeEventListener("connecttrail-personal-routes-updated",readLocal);window.removeEventListener("focus",refreshVisible);document.removeEventListener("visibilitychange",refreshVisible)};
  },[participantName]);
  const today=istanbulToday(new Date());
  const upcomingEvents=[...events].filter(event=>event.published&&!event.cancelledAt&&!event.completedAt&&event.rawDate>=today).sort((a,b)=>a.rawDate.localeCompare(b.rawDate)||a.time.localeCompare(b.time));
  const name=profile.name.trim()||participantName||(en?"Hiker":"Yürüyüşçü");
  return <div className="participant-dashboard">
    <header className="participant-dashboard-header"><a className="participant-dashboard-brand" href="#" onClick={event=>event.preventDefault()}><img src="/brand/patikayolcusu-logo.png" alt="ConnectTrail"/><span>CONNECT<b>TRAIL</b></span></a></header>
    <section className="participant-dashboard-welcome"><p className="participant-dashboard-kicker">{en?"READY FOR THE TRAIL?":"YENİ BİR ROTA KEŞFETMEYE HAZIR MISIN?"}</p><h1>{en?`Hello, ${name.split(/\s+/)[0]}`:`Merhaba, ${name.split(/\s+/)[0]}`}</h1><p>{en?"Find your next trail and enjoy the outdoors.":"Yeni bir rota keşfetmeye ve doğada vakit geçirmeye hazır mısın?"}</p></section>
    <button type="button" className="participant-dashboard-start" onClick={onStartWalk}><span className="participant-dashboard-hiker" aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="27" cy="7" r="5"/><path d="m23 14-7 12 8 5-4 12m4-29 8 8 8 1m-16 8 7 12m-8-17 10-1m6-9 5 25" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/></svg></span><span><strong>{en?"Create route":"Rota Oluştur"}</strong></span><b aria-hidden="true">›</b></button>
    <section className="participant-dashboard-feature"><div className="participant-dashboard-feature-head"><span className="participant-dashboard-section-icon">⌖</span><div><p className="participant-dashboard-kicker">{en?"OUTDOORS TOGETHER":"DOĞADA BİRLİKTE"}</p><h2>{en?"Live events":"Yayındaki etkinlikler"}</h2></div><button type="button" onClick={onOpenEvents}>{en?"All events":"Tümünü gör"}<b>›</b></button></div>
      {upcomingEvents.length?upcomingEvents.map(event=><ParticipantHomeEventCard key={event.id} event={event} language={language} organizingClubName={organizingClubName} organizingClubImage={organizingClubImage} onOpen={()=>onOpenEvent(event)}/>):<div className="participant-dashboard-event-empty"><span aria-hidden="true">🌿</span><div><strong>{en?"No live event yet":"Şu anda yayında etkinlik yok"}</strong><p>{en?"New hikes published by clubs will appear here.":"Kulüplerin yayınladığı yeni yürüyüşler burada görünecek."}</p><button type="button" onClick={onOpenEvents}>{en?"Explore events":"Etkinlikleri keşfet"} ›</button></div></div>}
      <div className="participant-dashboard-scenery"><div><span className="participant-dashboard-kicker">{en?"YOUR ROUTE ARCHIVE":"KAYITLI ROTALARIN"}</span><h3>{en?"Your saved routes":"Kaydettiğin rotalar"}</h3><p>{savedRouteCount?`${savedRouteCount} ${en?"saved routes":"kayıtlı rota"}`:(en?"Plans and completed hikes in one place.":"Planladığın ve tamamladığın yürüyüşler tek yerde.")}</p><button type="button" onClick={onOpenRouteArchive}>{en?"Open my routes":"Rotalarım"}<b>›</b></button></div><span className="participant-dashboard-scenery-mark" aria-hidden="true">⌁</span></div>
    </section>
    <ParticipantHomeUnreadNotifications language={language} onOpenNotifications={onOpenNotifications}/>
  </div>;
}

function ParticipantEventPhotoSlider({eventName,photos,coverPhotoId}:{eventName:string;photos:EventPhoto[];coverPhotoId?:string}) {
  const initialIndex=Math.max(0,photos.findIndex(photo=>photo.id===coverPhotoId));
  const [selected,setSelected]=useState(initialIndex);
  const [touchStart,setTouchStart]=useState<number|null>(null);
  const photo=photos[selected];
  const finishSwipe=(endX:number)=>{if(touchStart===null)return;const distance=endX-touchStart;if(Math.abs(distance)>45){setSelected(current=>distance<0?Math.min(photos.length-1,current+1):Math.max(0,current-1))}setTouchStart(null)};
  if(!photo)return null;
  const multiple=photos.length>1;
  return <section className="participant-photo-slider" aria-label={`${eventName} etkinlik fotoğrafları`}><div className="participant-photo-swipe" onTouchStart={event=>setTouchStart(event.touches[0].clientX)} onTouchEnd={event=>finishSwipe(event.changedTouches[0].clientX)}><img src={photo.url} alt={photo.caption||`${eventName} fotoğrafı ${selected+1}`}/>{multiple&&<><span className="participant-photo-count">{selected+1} / {photos.length}</span>{selected>0&&<button className="participant-photo-arrow previous" onClick={()=>setSelected(selected-1)} aria-label="Önceki fotoğraf">‹</button>}{selected<photos.length-1&&<button className="participant-photo-arrow next" onClick={()=>setSelected(selected+1)} aria-label="Sonraki fotoğraf">›</button>}<span className="participant-swipe-cue">↔ Sağa–sola kaydır</span></>}</div>{photo.caption&&<p className="participant-photo-caption">{photo.caption}</p>}{multiple&&<div className="participant-photo-dots" aria-label={`${photos.length} fotoğraf var`}>{photos.map((item,index)=><button key={item.id} className={index===selected?"active":""} onClick={()=>setSelected(index)} aria-label={`${index+1}. fotoğrafı göster`}/>)}</div>}</section>
}

async function createReportMap(points:RoutePoint[],width=1080,height=1920,horizontalPadding=200,verticalPadding=320){
  const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;const ctx=canvas.getContext("2d")!;ctx.fillStyle="#153c30";ctx.fillRect(0,0,width,height);
  if(!points.length)return{canvas,projected:[] as {x:number;y:number}[]};
  let zoom=3;for(let z=18;z>=3;z--){const projected=points.map(p=>osmWorldPoint(p,z));if(Math.max(...projected.map(p=>p.x))-Math.min(...projected.map(p=>p.x))<=width-horizontalPadding&&Math.max(...projected.map(p=>p.y))-Math.min(...projected.map(p=>p.y))<=height-verticalPadding){zoom=z;break}}
  const world=points.map(p=>osmWorldPoint(p,zoom));const xs=world.map(p=>p.x),ys=world.map(p=>p.y),cx=(Math.min(...xs)+Math.max(...xs))/2,cy=(Math.min(...ys)+Math.max(...ys))/2;
  const scale=Math.max(1,Math.min(2,(width-horizontalPadding)/Math.max(1,Math.max(...xs)-Math.min(...xs)),(height-verticalPadding)/Math.max(1,Math.max(...ys)-Math.min(...ys))));
  const viewWidth=width/scale,viewHeight=height/scale,origin={x:cx-viewWidth/2,y:cy-viewHeight/2};const tiles:Promise<void>[]=[];
  for(let y=Math.floor(origin.y/256);y<=Math.floor((origin.y+viewHeight)/256);y++)for(let x=Math.floor(origin.x/256);x<=Math.floor((origin.x+viewWidth)/256);x++){if(y<0||y>=2**zoom)continue;tiles.push(new Promise(resolve=>{const img=new Image();const wrappedX=((x%2**zoom)+2**zoom)%2**zoom;let stage=0;const finish=()=>{clearTimeout(timer);resolve()};const timer=setTimeout(finish,12000);const applySrc=(next:string)=>{if(!next.startsWith("blob:"))img.crossOrigin="anonymous";img.src=next};img.onload=()=>{clearTimeout(timer);ctx.drawImage(img,(x*256-origin.x)*scale,(y*256-origin.y)*scale,256*scale,256*scale);resolve()};img.onerror=()=>{if(stage===0){stage=1;applySrc(offlineTileApiUrl("satellite",zoom,wrappedX,y));return}if(stage===1){stage=2;applySrc(connectTrailTileFallback(zoom,wrappedX,y,"satellite"));return}finish()};resolveConnectTrailTileUrl("satellite",zoom,wrappedX,y).then(src=>applySrc(src)).catch(()=>applySrc(connectTrailTileFallback(zoom,wrappedX,y,"satellite")))}))}
  await Promise.all(tiles);const projected=world.map(p=>({x:(p.x-origin.x)*scale,y:(p.y-origin.y)*scale}));ctx.beginPath();projected.forEach((p,i)=>i&&!points[i].breakBefore?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.lineCap="round";ctx.lineJoin="round";ctx.strokeStyle="#fff";ctx.lineWidth=12;ctx.stroke();ctx.strokeStyle="#ee742d";ctx.lineWidth=8;ctx.stroke();
  ctx.save();ctx.fillStyle="#fff";ctx.strokeStyle="#ad4316";ctx.lineWidth=.6;for(const arrow of routeReportArrows(projected,points.map(point=>Boolean(point.breakBefore)),105)){const{x,y,ux,uy}=arrow;ctx.beginPath();ctx.moveTo(x+ux*4,y+uy*4);ctx.lineTo(x-ux*3-uy*2.5,y-uy*3+ux*2.5);ctx.lineTo(x-ux*3+uy*2.5,y-uy*3-ux*2.5);ctx.closePath();ctx.fill();ctx.stroke()}ctx.restore();
  [projected[0],projected.at(-1)!].forEach((p,i)=>{ctx.fillStyle=i?"#e87532":"#087b53";ctx.beginPath();ctx.arc(p.x,p.y,13,0,Math.PI*2);ctx.fill();ctx.strokeStyle="#fff";ctx.lineWidth=3;ctx.stroke();ctx.fillStyle="#fff";ctx.font="bold 22px Arial";ctx.textAlign="center";ctx.shadowColor="#000";ctx.shadowBlur=7;ctx.fillText(i?"Bitiş":"Başlangıç",Math.min(width-62,Math.max(62,p.x)),p.y+39);ctx.shadowBlur=0});
  ctx.textAlign="left";return{canvas,projected};
}

function drawReportOverlay(ctx:CanvasRenderingContext2D,name:string,stats:string[],activity:unknown="walk",gender:unknown="",figure:HTMLImageElement|null=null,avatar:HTMLImageElement|null=null,participantName=""){
  ctx.save();ctx.fillStyle="#fff";ctx.shadowColor="#000";ctx.shadowBlur=11;ctx.font="800 48px Arial";ctx.textAlign="left";ctx.fillText(name,32,72,690);
  ctx.font="700 36px Arial";ctx.textAlign="right";stats.forEach((value,index)=>ctx.fillText(value,1040,1490+index*65,530));
  ctx.font="800 40px Arial";ctx.textAlign="left";ctx.fillText("ConnectTrail",32,1860);ctx.restore();
  drawCornerAvatar(ctx,avatar,participantName||name,1080-32-128,32,128);
  drawActivityFigure(ctx,figure,15,108,380,.9);
}

function downloadConnectTrailFile(file:File){const link=document.createElement("a");link.href=URL.createObjectURL(file);link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),60000)}
async function shareConnectTrailFile(file:File,title:string,text:string):Promise<"shared"|"downloaded"|"cancelled">{
  try{if(await saveConnectTrailMedia(file,title,text))return "shared"}
  catch(error){const message=String((error as Error)?.message||"");if((error as Error)?.name==="AbortError"||/cancel/i.test(message))return "cancelled"}
  try{if(navigator.share&&navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title,text});return "shared"}}
  catch(error){if((error as Error).name==="AbortError")return "cancelled"}
  downloadConnectTrailFile(file);
  return "downloaded";
}
type AerialReportStage={map:{canvas:HTMLCanvasElement;projected:{x:number;y:number}[]};avatar:HTMLImageElement|null;figure:HTMLImageElement|null};
async function loadAerialReportStage(report:WalkReportData):Promise<AerialReportStage>{
  const route=report.points?.length?report.points:[[0,0]];
  const map=await createReportMap(route.map(point=>({lon:point[0],lat:point[1]})));
  let avatar:HTMLImageElement|null=null;
  if(report.participantPhoto){try{avatar=new Image();avatar.crossOrigin="anonymous";avatar.src=report.participantPhoto;await avatar.decode()}catch{avatar=null}}
  const figure=await loadActivityFigure(report.activity||"walk",reportGenderFor(report));
  return{map,avatar,figure};
}
function drawAerialReportFrame(ctx:CanvasRenderingContext2D,report:WalkReportData,language:Language,stage:AerialReportStage,progress:number){
  ctx.drawImage(stage.map.canvas,0,0);
  const points=stage.map.projected;
  if(points.length){
    const segments=points.slice(1).map((point,index)=>Math.hypot(point.x-points[index].x,point.y-points[index].y));
    const total=segments.reduce((sum,value)=>sum+value,0);
    let target=total*Math.max(0,Math.min(100,progress))/100;
    let x=points[points.length-1].x,y=points[points.length-1].y;
    for(let index=0;index<segments.length;index++){
      if(target<=segments[index]||index===segments.length-1){
        const ratio=Math.max(0,Math.min(1,target/Math.max(.001,segments[index])));
        x=points[index].x+(points[index+1].x-points[index].x)*ratio;
        y=points[index].y+(points[index+1].y-points[index].y)*ratio;
        break;
      }
      target-=segments[index];
    }
    ctx.fillStyle="#fff";ctx.beginPath();ctx.arc(x,y,16,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#087b53";ctx.beginPath();ctx.arc(x,y,10,0,Math.PI*2);ctx.fill();
  }
  drawReportOverlay(ctx,report.name,walkReportStatTexts(report,language,progress/100),report.activity||"walk",reportGenderFor(report),stage.figure,stage.avatar,report.participantName);
}

async function createAerialVideoFile(report:WalkReportData,language:Language,signal?:AbortSignal):Promise<File>{
  const abortError=()=>new DOMException("Video preparation cancelled","AbortError");
  if(signal?.aborted)throw abortError();
  const canvas=document.createElement("canvas");canvas.width=1080;canvas.height=1920;const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Canvas unavailable");
  const stage=await loadAerialReportStage(report);
  if(signal?.aborted)throw abortError();
  const render=(pct:number)=>drawAerialReportFrame(ctx,report,language,stage,pct);
  const safeName=report.name.replace(/[^a-z0-9ğüşöçıİĞÜŞÖÇ]+/gi,"-").toLocaleLowerCase("tr");
  const capture=(canvas as HTMLCanvasElement&{captureStream?:(fps?:number)=>MediaStream}).captureStream;
  if(typeof MediaRecorder==="undefined"||!capture)throw new Error("Video recording unavailable");
  const mime=["video/mp4;codecs=avc1.42E01E","video/mp4","video/webm;codecs=vp9","video/webm;codecs=vp8","video/webm"].find(value=>MediaRecorder.isTypeSupported(value));
  if(!mime)throw new Error("Video format unavailable");
  const stream=capture.call(canvas,30);
  let recorder:MediaRecorder;
  try{recorder=new MediaRecorder(stream,{mimeType:mime})}catch(error){stream.getTracks().forEach(track=>track.stop());throw error}
  const chunks:BlobPart[]=[];
  const onAbort=()=>{if(recorder.state!=="inactive")recorder.stop()};
  signal?.addEventListener("abort",onAbort,{once:true});
  const {promise:recorded,resolve,reject}=Promise.withResolvers<Blob>();
  recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data)};
  recorder.onerror=()=>reject(new Error("Video recording failed"));
  recorder.onstop=()=>{if(signal?.aborted){reject(abortError());return}const blob=new Blob(chunks,{type:mime.startsWith("video/mp4")?"video/mp4":"video/webm"});if(blob.size)resolve(blob);else reject(new Error("Empty video"))};
  try{
    render(0);
    recorder.start();
    const started=performance.now();
    const {promise:finished,resolve:finish}=Promise.withResolvers<void>();
    const frame=(now:number)=>{if(signal?.aborted){if(recorder.state!=="inactive")recorder.stop();finish();return}const pct=Math.min(100,(now-started)/AERIAL_REPLAY_DURATION_MS*100);render(pct);if(pct<100)requestAnimationFrame(frame);else finish()};
    requestAnimationFrame(frame);
    await finished;
    if(signal?.aborted){try{await recorded}catch(error){throw error}throw abortError()}
    if(recorder.state!=="inactive")recorder.stop();
    const blob=await recorded;
    if(signal?.aborted)throw abortError();
    const extension=mime.startsWith("video/mp4")?"mp4":"webm";
    return new File([blob],`${safeName}-kusbakisi.${extension}`,{type:blob.type});
  }finally{
    signal?.removeEventListener("abort",onAbort);
    if(recorder.state!=="inactive")recorder.stop();
    stream.getTracks().forEach(track=>track.stop());
  }
}
function useAerialVideoPreparation(report:WalkReportData,language:Language,enabled:boolean){
  const [video,setVideo]=useState<File|null>(null);
  const [preparing,setPreparing]=useState(false);
  const [error,setError]=useState("");
  const reportRef=useRef(report);reportRef.current=report;
  const languageRef=useRef(language);languageRef.current=language;
  const preparationKey=`${report.id}|${report.completedAt}|${report.name}|${report.points?.length||0}|${language}`;
  useEffect(()=>{
    if(!enabled){setVideo(null);setPreparing(false);setError("");return}
    let active=true;const controller=new AbortController();
    setVideo(null);setPreparing(true);setError("");
    const timer=window.setTimeout(()=>{
      void createAerialVideoFile(reportRef.current,languageRef.current,controller.signal).then(file=>{
        if(!active||controller.signal.aborted)return;
        setVideo(file);setPreparing(false);
      }).catch(()=>{
        if(!active||controller.signal.aborted)return;
        setPreparing(false);
        setError(languageRef.current==="en"?"Video could not be prepared on this device":"Bu cihazda video hazırlanamadı");
      });
    },600);
    return()=>{active=false;window.clearTimeout(timer);controller.abort()};
  },[enabled,preparationKey]);
  return {video,preparing,error};
}

function WalkReport({report,language,onClose,notify,participantHistory=false}:{report:WalkReportData;language:Language;onClose:()=>void;notify:(s:string)=>void;participantHistory?:boolean}) {
  const currentClubName=useClubName();
  report={...report,clubName:currentClubName};
  const canvasRef=useRef<HTMLCanvasElement>(null);
  const [aerialOpen,setAerialOpen]=useState(false);
  const [shareFile,setShareFile]=useState<File|null>(null);
  const [reportAction]=useState<"share"|"save">("save");
  const routeFinished=(report.points?.length||0)>1&&(participantHistory||typeof window==="undefined"||appStorage.getItem("patikayolcusu-walk-active")!=="true");
  const reportMapPoints=savedRouteMapPoints(report);
  const reportGender=reportGenderFor(report);
  const reportStats=walkReportStats(report,language);
  const {video:aerialVideo,preparing:aerialPreparing}=useAerialVideoPreparation(report,language,routeFinished&&!participantHistory&&reportMapPoints.length>1);
  const drawReport=async()=>{const canvas=canvasRef.current;if(!canvas)return null;canvas.width=1080;canvas.height=1920;const ctx=canvas.getContext("2d");if(!ctx)return null;const map=await createReportMap(reportMapPoints);ctx.drawImage(map.canvas,0,0);let avatar:HTMLImageElement|null=null;if(report.participantPhoto){try{avatar=new Image();avatar.crossOrigin="anonymous";avatar.src=report.participantPhoto;await avatar.decode()}catch{avatar=null}}const figure=await loadActivityFigure(report.activity||"walk",reportGender);drawReportOverlay(ctx,report.name,walkReportStatTexts(report,language),report.activity||"walk",reportGender,figure,avatar,report.participantName);return canvas};
  const makeReportFile=async()=>{const canvas=await drawReport();if(!canvas)return null;const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/png",.95));return blob?new File([blob],`${report.name.replace(/\s+/g,"-").toLocaleLowerCase("tr")}-rapor.png`,{type:"image/png"}):null};
  const downloadFile=(file:File)=>{const link=document.createElement("a");link.href=URL.createObjectURL(file);link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)};
  const openReportAction=async()=>{const file=await makeReportFile();if(!file)return;try{if(navigator.share&&navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:report.name,text:`ConnectTrail · ${report.name}`});return}}catch(error){if((error as Error).name==="AbortError")return}downloadFile(file);notify(language==="en"?"Report saved; you can share it from Photos":"Rapor kaydedildi; Fotoğraflar'dan paylaşabilirsiniz")};
  const sharePreparedReport=async()=>{if(!shareFile)return;try{if(navigator.share&&navigator.canShare?.({files:[shareFile]})){await navigator.share({files:[shareFile],title:report.name,text:`ConnectTrail · ${report.name}`});return}}catch(error){if((error as Error).name==="AbortError")return}downloadFile(shareFile);notify(language==="en"?"Report saved; you can share it from Photos":"Rapor kaydedildi; Fotoğraflar'dan paylaşabilirsiniz")};
    return <div className={`walk-report-overlay ${participantHistory?"participant-history-report":""}`} role="dialog" aria-modal="true" aria-label="Yürüyüş raporu"><section className="walk-report-card">{reportMapPoints.length>1?<div className="walk-report-live-map"><RealRouteMap points={reportMapPoints} interactive layer="satellite" reportFit/></div>:<div className="report-map-empty">{language==="en"?"No recorded GPS route":"Kaydedilmiş GPS rotası yok"}</div>}<header><small>{report.clubName.toLocaleUpperCase(language==="en"?"en-US":"tr-TR")}</small><h1>{report.name}</h1><span>{new Intl.DateTimeFormat(language==="en"?"en-US":"tr-TR",{dateStyle:"long"}).format(new Date(report.completedAt))}</span><div className="walk-report-avatar" title={report.participantName}>{report.participantPhoto?<img src={report.participantPhoto} alt={`${report.participantName} profil fotoğrafı`}/>:<span>{report.participantName.split(" ").filter(Boolean).slice(0,2).map(v=>v[0]).join("")||"●"}</span>}</div></header><div className="walk-report-stats">{reportStats.map(stat=><span key={stat.key}><strong>{stat.key==="steps"?stat.value:stat.text}</strong><small>{stat.label}</small></span>)}</div><footer><b>ConnectTrail</b></footer></section><div className="walk-report-actions social report-save-only"><button className="aerial-replay-open" disabled={!routeFinished} onClick={()=>routeFinished?setAerialOpen(true):notify(language==="en"?"Aerial replay opens after the route is completed":"Kuşbakışı tekrar parkur tamamlandıktan sonra açılır")}>⌁ {routeFinished?(language==="en"?"Aerial replay":"Kuşbakışı izle"):(language==="en"?"Available after finish":"Parkur bitince açılır")}</button><button className="report-share-button" data-combined-label={language==="en"?"↗⇩  Share / Save":"↗⇩  Paylaş / Kaydet"} onClick={()=>openReportAction()}>↗ {language==="en"?"Share":"Paylaş"}</button><button className="report-save-button" onClick={()=>openReportAction()}>⇩ {language==="en"?"Save":"Kaydet"}</button><button className="report-close-button" onClick={onClose}>{language==="en"?"Close":"Kapat"}</button></div><canvas ref={canvasRef} hidden/>{shareFile&&<div className="connect-share-dialog report-save-dialog" role="dialog" aria-modal="true"><div className="connect-share-sheet"><button className="connect-share-close" onClick={()=>setShareFile(null)}>×</button><div className="connect-share-brand report"><span>{reportAction==="share"?"↗":"⇩"}</span><div><small>CONNECTTRAIL</small><h3>{reportAction==="share"?(language==="en"?"Report is ready to share":"Rapor paylaşmaya hazır"):(language==="en"?"Report is ready":"Rapor kayda hazır")}</h3></div></div><div className="connect-share-preview"><canvas aria-hidden="true"/><div><strong>{report.name}</strong><span>{report.distanceKm.toLocaleString(language==="en"?"en-US":"tr-TR")} km · {formatDuration(report.durationSeconds)}</span></div></div><p>{reportAction==="share"?(language==="en"?"Share the completed hike report using your phone's sharing menu.":"Tamamlanan yürüyüş raporunu telefonunuzun paylaşım menüsüyle gönderebilirsiniz."):(language==="en"?"Save the completed hike report to your phone as an image.":"Tamamlanan yürüyüş raporunu telefonunuza görsel olarak kaydedebilirsiniz.")}</p><div className="report-ready-actions"><button onClick={()=>{downloadFile(shareFile);notify(language==="en"?"Report image saved":"Rapor fotoğraf olarak kaydedildi")}}>⇩ {language==="en"?"Save":"Kaydet"}</button><button className="primary" onClick={sharePreparedReport}>↗ {language==="en"?"Share":"Paylaş"}</button></div><button className="connect-share-cancel" onClick={()=>setShareFile(null)}>← {language==="en"?"Back to report":"Rapora dön"}</button></div></div>}{aerialOpen&&<AerialRouteReplay report={report} language={language} notify={notify} onClose={()=>setAerialOpen(false)} preparedVideo={aerialVideo} preparingPrepared={aerialPreparing}/>}</div>
}

const AERIAL_REPLAY_DURATION_MS=15000;

function AerialRouteReplay({report,language,notify,onClose,preparedVideo=null,preparingPrepared=false}:{report:WalkReportData;language:Language;notify:(s:string)=>void;onClose:()=>void;preparedVideo?:File|null;preparingPrepared?:boolean}){
  const [progress,setProgress]=useState(0);
  const [playing,setPlaying]=useState(true);
  const [saving,setSaving]=useState(false);
  const [videoExport,setVideoExport]=useState<File|null>(preparedVideo||null);
  useEffect(()=>{if(preparedVideo)setVideoExport(preparedVideo)},[preparedVideo]);
  const [activePhoto,setActivePhoto]=useState<RoutePhoto|null>(null);
  const [photoScope,setPhotoScope]=useState<"mine"|"group">("mine");
  const [allRoutePhotos]=useState<RoutePhoto[]>(()=>{if(typeof window==="undefined")return[];try{const photos:RoutePhoto[]=JSON.parse(appStorage.getItem("patikayolcusu-live-route-photos")||"[]");return photos.filter(photo=>photo.routeName===report.name||photo.eventId===report.id)}catch{return[]}});
  const viewerRole:RoutePhoto["ownerRole"]=report.participantName===report.guideName?"Ana Rehber":report.participantName===report.sweepName?"Artçı Rehber":"Katılımcı";
  const viewerId=`${report.participantName.trim().toLocaleLowerCase("tr-TR")}:${viewerRole}`;
  const canViewGroup=viewerRole==="Ana Rehber";
  const ownRoutePhotos=allRoutePhotos.filter(photo=>photo.ownerId===viewerId||(!photo.ownerId&&photo.guideName===report.participantName)).slice(0,5);
  const replayPhotos=canViewGroup&&photoScope==="group"?allRoutePhotos:ownRoutePhotos;
  const shownPhotos=useRef<Set<string>>(new Set());
  const replayCanvasRef=useRef<HTMLCanvasElement>(null);
  const replayStageRef=useRef<AerialReportStage|null>(null);
  const replayReportRef=useRef(report);replayReportRef.current=report;
  const [replayStageReady,setReplayStageReady]=useState(0);
  useEffect(()=>{let active=true;replayStageRef.current=null;void loadAerialReportStage(replayReportRef.current).then(stage=>{if(!active)return;replayStageRef.current=stage;setReplayStageReady(value=>value+1)}).catch(()=>{});return()=>{active=false}},[report.id,report.completedAt,report.name,report.points.length,report.participantPhoto,report.participantName,report.activity]);
  useEffect(()=>{if(!playing)return;const timer=window.setInterval(()=>setProgress(value=>{if(value>=100){setPlaying(false);return 100}return Math.min(100,value+1)}),AERIAL_REPLAY_DURATION_MS/100);return()=>window.clearInterval(timer)},[playing]);
  useEffect(()=>{if(!playing||activePhoto||!replayPhotos.length)return;const photo=replayPhotos.find((item,index)=>progress>=((index+1)/(replayPhotos.length+1))*100&&!shownPhotos.current.has(item.id));if(!photo)return;shownPhotos.current.add(photo.id);setActivePhoto(photo);setPlaying(false);const timer=window.setTimeout(()=>{setActivePhoto(null);setPlaying(true)},2400);return()=>window.clearTimeout(timer)},[progress,playing,activePhoto,replayPhotos]);
  useEffect(()=>{shownPhotos.current.clear();setActivePhoto(null);setProgress(0)},[photoScope,report.id,replayPhotos.length]);
  useEffect(()=>{const canvas=replayCanvasRef.current,ctx=canvas?.getContext("2d"),stage=replayStageRef.current;if(!canvas||!ctx||!stage)return;drawAerialReportFrame(ctx,report,language,stage,progress)},[progress,replayStageReady,report,language]);
  const replay=()=>{shownPhotos.current.clear();setActivePhoto(null);setProgress(0);setPlaying(true)};
  const locale=language==="en"?"en-US":"tr-TR";
  const saveReplay=async()=>{
    if(saving||preparingPrepared)return;
    setSaving(true);
    notify(language==="en"?"Preparing aerial video…":"Kuşbakışı video hazırlanıyor…");
    try{
      const generatedFile=await createAerialVideoFile(report,language);
      try{if(await saveConnectTrailMedia(generatedFile,`ConnectTrail · ${report.name}`,"ConnectTrail kuşbakışı rota videosu")){setVideoExport(null);notify(language==="en"?"Phone save menu opened":"Telefonun kaydetme menüsü açıldı");return}}catch{/* Offer the generated file in the dialog. */}
      setVideoExport(generatedFile);
      notify(language==="en"?"Aerial video is ready":"Kuşbakışı video hazır");
    }catch{notify(language==="en"?"Video could not be prepared on this device":"Bu cihazda video hazırlanamadı")}
    finally{setSaving(false)}
  };
  const downloadVideo=()=>{if(videoExport)downloadConnectTrailFile(videoExport)};
  const shareVideo=async()=>{if(!videoExport)return;const result=await shareConnectTrailFile(videoExport,`ConnectTrail · ${report.name}`,"ConnectTrail kuşbakışı rota videosu");if(result==="downloaded")notify(language==="en"?"Video downloaded. Attach it in WhatsApp Web.":"Video indirildi. WhatsApp Web'de dosyayı ekleyin.");else if(result==="shared")notify(language==="en"?"Share menu opened":"Paylaşım menüsü açıldı")};
  return <div className="aerial-replay-overlay" role="dialog" aria-modal="true" aria-label={language==="en"?"Aerial route replay":"Kuşbakışı rota tekrarı"}>
    <div className="aerial-replay-poster"><canvas ref={replayCanvasRef} className="aerial-replay-canvas" width={1080} height={1920} aria-label={`${report.name} ${language==="en"?"aerial route report":"kuşbakışı rota raporu"}`}/></div>
    {activePhoto&&<aside className="aerial-photo-pop"><img src={activePhoto.dataUrl} alt=""/><div><b>{language==="en"?"ROUTE PHOTO":"ROTA FOTOĞRAFI"}</b><strong>{new Intl.DateTimeFormat(locale,{hour:"2-digit",minute:"2-digit"}).format(new Date(activePhoto.capturedAt))}</strong><small>{activePhoto.latitude.toFixed(5)}, {activePhoto.longitude.toFixed(5)}</small></div></aside>}
    <div className="aerial-replay-meta">{canViewGroup?<button type="button" className="aerial-photo-scope" onClick={()=>setPhotoScope(value=>value==="mine"?"group":"mine")}>{photoScope==="mine"?(language==="en"?"My photos":"Fotoğraflarım"):(language==="en"?"Group photos":"Grup fotoğrafları")} · {replayPhotos.length} · {language==="en"?"tap to switch":"değiştirmek için dokun"}</button>:<span className="aerial-photo-count">{(language==="en"?"My photos":"Fotoğraflarım")} · {replayPhotos.length}/5</span>}</div>
    <div className="aerial-timeline"><i style={{width:`${progress}%`}}/><span>{Math.round(progress)}%</span></div>
    <footer><button onClick={()=>setPlaying(value=>!value)} disabled={Boolean(activePhoto)}>{playing?"Ⅱ":"▶"} {playing?(language==="en"?"Pause":"Duraklat"):(language==="en"?"Continue":"Devam")}</button><button onClick={replay}>↻ {language==="en"?"Replay":"Baştan izle"}</button><button className="aerial-save-video" disabled={saving||preparingPrepared} onClick={saveReplay}>⇩ {saving||preparingPrepared?(language==="en"?"Preparing…":"Hazırlanıyor…"):(language==="en"?"Save video":"Videoyu kaydet")}</button><button onClick={onClose}>{language==="en"?"Close":"Kapat"}</button></footer>
    {videoExport&&<div className="video-export-dialog"><section><button className="video-export-close" onClick={()=>setVideoExport(null)}>×</button><div className="video-export-icon">▶</div><small>CONNECTTRAIL</small><h3>{language==="en"?"Aerial video is ready":"Kuşbakışı video hazır"}</h3><p>{language==="en"?"The video will stay inside the app until you choose Share / Save.":"Video, siz Paylaş / Kaydet seçeneğine dokunana kadar uygulama içinde kalır."}</p><strong>{videoExport.name}</strong><button className="primary" onClick={shareVideo}>↗ {language==="en"?"Share on WhatsApp / Save":"WhatsApp'ta Paylaş / Kaydet"}</button><button onClick={downloadVideo}>⇩ {language==="en"?"Download video":"Videoyu indir"}</button><button onClick={()=>setVideoExport(null)}>← {language==="en"?"Back to replay":"Kuşbakışına dön"}</button></section></div>}
  </div>;
}


function Clubs({notify,language}:{notify:(s:string)=>void;language:Language}) {
  const [clubs,setClubs]=useState<HikingClub[]>(hikingClubs);
  const [clubsLoading,setClubsLoading]=useState(true);
  const [membershipBusy,setMembershipBusy]=useState("");
  const ownClubName=useClubName();
  const ownClubImage=useClubImage();
  const [membership,setMembership]=useState<Record<string,"member"|"pending"|"left"|"rejected">>({});
  const [leaveClub,setLeaveClub]=useState<HikingClub|null>(null);
  const loadDirectory=async()=>{setClubsLoading(true);try{const response=await apiFetch("/api/clubs?directory=1",{headers:clubAuthHeaders(),cache:"no-store"});const data=await response.json() as {clubs?:Array<HikingClub&{membershipStatus?:string|null}>;error?:string};if(!response.ok)throw new Error(data.error||"Kulüpler yüklenemedi.");const rows=data.clubs||[];setClubs(rows);const statuses:Record<string,"member"|"pending"|"left"|"rejected">={};for(const club of rows){if(club.id&&club.membershipStatus){const value=club.membershipStatus;statuses[club.id]=value==="active"?"member":value==="pending"?"pending":value==="rejected"?"rejected":"left"}}setMembership(statuses)}catch(error){setClubs([]);notify(error instanceof Error?error.message:"Kulüpler yüklenemedi")}finally{setClubsLoading(false)}};
  const changeMembership=async(club:HikingClub,status:"pending"|"left")=>{if(!club.id)return;setMembershipBusy(club.id);try{const profile=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}");const response=await apiFetch("/api/club-memberships",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({action:status==="left"?"leave":"request",clubId:club.id,name:profile.name||currentProfileName(),phone:profile.phone||""})});const data=await response.json() as {status?:string;error?:string};if(!response.ok)throw new Error(data.error||"Üyelik değişikliği kaydedilemedi.");setMembership(current=>({...current,[club.id!]:data.status==="active"?"member":data.status==="pending"?"pending":"left"}));setLeaveClub(null);notify(status==="left"?(language==="en"?"Your membership has ended":"Üyeliğiniz sonlandırıldı"):`${language==="en"?"Membership request sent to:":"Üyelik talebiniz gönderildi:"} ${club.name}`)}catch(error){notify(error instanceof Error?error.message:(language==="en"?"Could not save membership":"Üyelik değişikliği kaydedilemedi"))}finally{setMembershipBusy("")}};
  const [country,setCountry]=useState("");
  const [province,setProvince]=useState("");
  const [district,setDistrict]=useState("");
  const loadDirectoryRef=useRef(loadDirectory); loadDirectoryRef.current=loadDirectory;
  useEffect(()=>{void loadDirectoryRef.current();const refresh=()=>void loadDirectoryRef.current();window.addEventListener("patikayolcusu-club-profile-updated",refresh);window.addEventListener("storage",refresh);return()=>{window.removeEventListener("patikayolcusu-club-profile-updated",refresh);window.removeEventListener("storage",refresh)}},[]);
  const locale=language==="en"?"en":"tr";
  const regionNames=new Intl.DisplayNames([locale],{type:"region"});
  const countries=Country.getAllCountries().map(item=>({...item,label:regionNames.of(item.isoCode)||item.name})).sort((a,b)=>a.label.localeCompare(b.label,locale));
  const selectedCountry=Country.getCountryByCode(country);
  const provinces=country?State.getStatesOfCountry(country).sort((a,b)=>a.name.localeCompare(b.name,locale)):[];
  const selectedProvince=provinces.find(item=>item.isoCode===province);
  const districts=country&&province?City.getCitiesOfState(country,province).sort((a,b)=>a.name.localeCompare(b.name,locale)):[];
  const normalized=(value:string)=>value.trim().toLocaleLowerCase(locale);
  const countryAliases=country?[selectedCountry?.name||"",new Intl.DisplayNames(["tr"],{type:"region"}).of(country)||"",new Intl.DisplayNames(["en"],{type:"region"}).of(country)||""].map(normalized):[];
  const hasLocationFilter=Boolean(country||province||district);
  const isMemberClub=(club:HikingClub)=>Boolean(club.id&&(membership[club.id]==="member"||club.membershipStatus==="active"));
  const filtered=hasLocationFilter?clubs.filter(club=>(!country||countryAliases.includes(normalized(club.country)))&&(!province||normalized(club.province)===normalized(selectedProvince?.name||""))&&(!district||normalized(club.district)===normalized(district))):clubs.filter(isMemberClub);
  const resetSearch=()=>{setCountry("");setProvince("");setDistrict("")};
  const copy=language==="en"?{
    eyebrow:"COMMUNITY",title:"Find your hiking club",intro:"Discover trusted outdoor communities near you.",search:"Location filters",hint:"Choose a country, then narrow the results by region.",clear:"Clear filters",country:"Country",countryPick:"Select country",province:"State / Province",provincePick:"Select state or province",district:"District / City",districtPick:"Select district or city",all:"Your clubs",found:"clubs found",empty:"No registered club was found in this region",retry:"Try a nearby city or clear the filters.",noMembership:"You are not a member of any club yet",noMembershipHint:"Choose a country, state or city to search for clubs.",members:"members",walks:"hikes",distance:"total distance",reviews:"reviews",join:"Request membership",sent:"Your membership request was sent to",location:"Location"
  }:{
    eyebrow:"TOPLULUK",title:"Yürüyüş kulübünü bul",intro:"Yakınındaki güvenilir doğa topluluklarını keşfet.",search:"Konum filtreleri",hint:"Önce ülkeyi seç, ardından bölgeyi daralt.",clear:"Filtreleri temizle",country:"Ülke",countryPick:"Ülke seçin",province:"İl / Eyalet",provincePick:"İl veya eyalet seçin",district:"İlçe / Şehir",districtPick:"İlçe veya şehir seçin",all:"Üye olduğun kulüpler",found:"kulüp bulundu",empty:"Bu bölgede kayıtlı kulüp bulunamadı",retry:"Yakın bir bölgeyi deneyebilir veya filtreleri temizleyebilirsin.",noMembership:"Henüz bir kulübe üye değilsiniz",noMembershipHint:"Kulüp aramak için ülke, il veya ilçe seçin.",members:"üye",walks:"yürüyüş",distance:"toplam mesafe",reviews:"değerlendirme",join:"Üyelik talebi gönder",sent:"Üyelik talebiniz gönderildi:",location:"Konum"
  };
  const activeLocation=[district,selectedProvince?.name,country?regionNames.of(country):""].filter(Boolean).join(" · ");
  return <div className="page clubs-page">{leaveClub&&<Modal danger title={language==="en"?"End membership?":"Üyeliğiniz sonlandırılsın mı?"} text={leaveClub.name} confirm={language==="en"?"End my membership":"Üyeliğimi sonlandır"} onCancel={()=>setLeaveClub(null)} onConfirm={()=>void changeMembership(leaveClub,"left")}/>}
    <header className="club-discovery-hero">
      <div className="club-discovery-brand"><span aria-hidden="true">⌖</span><b>CONNECT<strong>TRAIL</strong></b></div>
      <p className="eyebrow">{copy.eyebrow}</p><h1>{copy.title}</h1><p className="club-discovery-intro">{copy.intro}</p>
    </header>
    <section className="club-region-search" aria-label="Kulüp bölge araması">
      <div className="club-search-heading"><span aria-hidden="true">⌖</span><div><strong>{copy.search}</strong><small>{copy.hint}</small></div>{country&&<button onClick={resetSearch}>× {copy.clear}</button>}</div>
      <div className="club-location-fields">
        <label><span>{copy.country}</span><div><i aria-hidden="true">◎</i><select value={country} onChange={e=>{setCountry(e.target.value);setProvince("");setDistrict("")}}><option value="">{copy.countryPick}</option>{countries.map(item=><option key={item.isoCode} value={item.isoCode}>{item.label}</option>)}</select></div></label>
        <label><span>{copy.province}</span><div><i aria-hidden="true">◇</i><select value={province} disabled={!country} onChange={e=>{setProvince(e.target.value);setDistrict("")}}><option value="">{copy.provincePick}</option>{provinces.map(item=><option key={item.isoCode} value={item.isoCode}>{item.name}</option>)}</select></div></label>
        <label><span>{copy.district}</span><div><i aria-hidden="true">⌾</i><select value={district} disabled={!province} onChange={e=>setDistrict(e.target.value)}><option value="">{copy.districtPick}</option>{districts.map(item=><option key={`${item.name}-${item.latitude}-${item.longitude}`} value={item.name}>{item.name}</option>)}</select></div></label>
      </div>
    </section>
    <div className="club-results-title"><div><strong>{hasLocationFilter ? `${filtered.length} ${copy.found}` : copy.all}</strong>{activeLocation&&<small><i>⌖</i>{activeLocation}</small>}</div><span>{filtered.length}</span></div>
    {clubsLoading?<div className="club-search-empty"><span>⌖</span><strong>{language==="en"?"Loading clubs…":"Kulüpler yükleniyor…"}</strong></div>:filtered.length?<div className="people clubs">{filtered.map(club=>{const initials=club.name.split(" ").filter(Boolean).slice(0,2).map(word=>word[0]).join("");const isOwnClub=club.name===ownClubName;const status=club.id?membership[club.id]:undefined;return <article key={club.id||club.name} className={`club-discovery-card${isOwnClub?" member-club-card":""}`}><header><span className="club-logo">{isOwnClub&&ownClubImage?<img src={ownClubImage} alt={`${club.name} logosu`}/>:initials}</span><div className="club-card-copy"><strong>{club.name}</strong><span className="club-score"><b>★ {club.rating.toFixed(1)}</b><i>{club.reviews} {copy.reviews}</i></span></div></header><div className="club-location-detail" aria-label={copy.location}><span><small>{copy.country}</small><b>{club.country||"—"}</b></span><span><small>{copy.province}</small><b>{club.province||"—"}</b></span><span><small>{copy.district}</small><b>{club.district||"—"}</b></span></div><div className="club-public-stats"><span><b>{club.members.toLocaleString(locale)}</b><small>{copy.members}</small></span><span><b>{club.walks}</b><small>{copy.walks}</small></span><span><b>{club.kilometers.toLocaleString(locale)} km</b><small>{copy.distance}</small></span></div><button className="club-join-button" disabled={status==="pending"||membershipBusy===club.id} onClick={()=>status==="member"?setLeaveClub(club):void changeMembership(club,"pending")}><span>{status==="pending"?(language==="en"?"Awaiting club approval":"Kulüp onayı bekliyor"):status==="member"?(language==="en"?"End my membership":"Üyeliğimi sonlandır"):status==="rejected"?(language==="en"?"Apply again":"Yeniden başvur"):copy.join}</span><b>›</b></button></article>})}</div>:<div className="club-search-empty"><span>⌖</span><strong>{hasLocationFilter?copy.empty:copy.noMembership}</strong><small>{hasLocationFilter?copy.retry:copy.noMembershipHint}</small>{country&&<button onClick={resetSearch}>{copy.clear}</button>}</div>}
  </div>
}

const personalRouteStorageKey="connecttrail-personal-route-plans-v1";
const activePersonalRouteRecordingKey="connecttrail-active-route-recording-v1";
const routeToPersonalPlan=(route:SavedRoute):PersonalRoutePlan=>{
  const routeKey=route.routeKey||undefined;
  const localId=routeKey?.startsWith("planner:")?Number(routeKey.slice("planner:".length)):route.id;
  const points=(route.points||[]).map(point=>({lon:Number(point[0]),lat:Number(point[1]),...(typeof point[2]==="number"?{ele:point[2]}:{})})).filter(point=>Number.isFinite(point.lon)&&Number.isFinite(point.lat));
  const date=route.completedAt||new Date().toISOString();
  return {id:Number.isFinite(localId)?localId:route.id,routeKey,name:route.name,mode:route.routeMode||"recorded",status:route.status==="draft"||route.status==="suggested"?route.status:"saved",activity:route.activity||"walk",startName:route.startName||"",endName:route.endName||"",routeType:route.routeType||"Tek yön",distanceKm:route.distanceKm||0,durationMinutes:Math.max(1,Math.round((route.durationSeconds||0)/60)),averageSpeedKmh:route.averageSpeedKmh||0,notes:route.notes||"",points,createdAt:date,updatedAt:date};
};
const personalRouteReplayReport=(route:PersonalRoutePlan,participantName:string,participantPhoto:string,participantGender:ProfileGender="male"):WalkReportData=>{
  const elevation=personalRouteElevation(route.points)||{min:0,max:0,gain:0};
  const now=route.updatedAt||route.createdAt||new Date().toISOString();
  const averageSpeedKmh=route.averageSpeedKmh||Number((route.distanceKm/Math.max(route.durationMinutes/60,1/60)).toFixed(1));
  return{id:route.id,routeKey:route.routeKey||`planner:${route.id}`,name:route.name,completedAt:now,distanceKm:route.distanceKm,durationSeconds:route.durationMinutes*60,movingDurationSeconds:route.durationMinutes*60,elevationGainM:elevation.gain,minElevationM:elevation.min,maxElevationM:elevation.max,averageSpeedKmh,maxSpeedKmh:averageSpeedKmh,routeType:route.routeType,guideName:participantName,points:route.points.map(point=>[point.lon,point.lat,...(typeof point.ele==="number"?[point.ele]:[])]),elevationProfile:route.points.map(point=>point.ele).filter((value):value is number=>typeof value==="number"),activity:route.activity||"walk",routeMode:route.mode,status:"completed",stepCount:route.activity==="bike"?0:estimateSteps(route.distanceKm),stepSource:"estimated",clubName:"",sweepName:"",participantName,participantPhoto,participantGender,eligibleParticipants:[]};
};
async function syncLegacyRouteArchive(profileName:string){
  await flushQueuedRouteWrites().catch(()=>({synced:0,remaining:0}));
  const readArray=<T,>(key:string):T[]=>{try{const value=JSON.parse(appStorage.getItem(key)||"[]");return Array.isArray(value)?value:[]}catch{return []}};
  const currentResponse=await apiFetch("/api/routes",{cache:"no-store"});
  if(!currentResponse.ok)throw new Error("Route archive unavailable");
  const current=await currentResponse.json() as SavedRoute[];
  const knownKeys=new Set((Array.isArray(current)?current:[]).map(route=>route.routeKey).filter((key):key is string=>Boolean(key)));
  const plans=readArray<PersonalRoutePlan>(personalRouteStorageKey);
  const reports=readArray<WalkReportData>("patikayolcusu-walk-reports");
  const archived=readArray<SavedRoute>("patikayolcusu-participant-routes");
  const reportIds=new Set(reports.map(route=>route.id));
  const rows:Array<Record<string,unknown>>=[
    ...plans.map(route=>({routeKey:route.routeKey||("planner:"+route.id),name:route.name,routeMode:route.mode,status:route.status,activity:route.activity||"walk",startName:route.startName,endName:route.endName,routeType:route.routeType,distanceKm:route.distanceKm,durationSeconds:Math.max(60,route.durationMinutes*60),movingDurationSeconds:Math.max(60,route.durationMinutes*60),averageSpeedKmh:route.averageSpeedKmh||0,guideName:profileName,points:(route.points||[]).map(point=>[point.lon,point.lat,point.ele]),elevationProfile:(route.points||[]).map(point=>point.ele).filter((value):value is number=>typeof value==="number"),notes:route.notes,completedAt:route.updatedAt||route.createdAt})),
    ...reports.filter(route=>route&&Number.isFinite(route.id)&&route.name&&route.completedAt).map(route=>({routeKey:"walk-report:"+route.id,name:route.name,routeMode:"recorded",status:"completed",activity:route.activity||"walk",routeType:route.routeType,distanceKm:route.distanceKm,durationSeconds:route.durationSeconds,movingDurationSeconds:route.movingDurationSeconds||route.durationSeconds,stepCount:route.stepCount||0,elevationGainM:route.elevationGainM,minElevationM:route.minElevationM,maxElevationM:route.maxElevationM,averageSpeedKmh:route.averageSpeedKmh,maxSpeedKmh:route.maxSpeedKmh,guideName:route.guideName||profileName,points:route.points||[],elevationProfile:route.elevationProfile||[],completedAt:route.completedAt,metadata:{clubName:route.clubName,sweepName:route.sweepName,participantName:route.participantName||profileName,participantPhoto:route.participantPhoto,eligibleParticipants:route.eligibleParticipants}})),
    ...archived.filter(route=>!reportIds.has(route.id)).map(route=>({routeKey:"participant-route:"+route.id,name:route.name,routeMode:route.routeMode||"recorded",status:route.status||"completed",activity:route.activity||"walk",routeType:route.routeType,distanceKm:route.distanceKm,durationSeconds:route.durationSeconds,movingDurationSeconds:route.movingDurationSeconds||route.durationSeconds,elevationGainM:route.elevationGainM,minElevationM:route.minElevationM,maxElevationM:route.maxElevationM,averageSpeedKmh:route.averageSpeedKmh,maxSpeedKmh:route.maxSpeedKmh,stepCount:route.stepCount||0,guideName:route.guideName||profileName,points:route.points||[],elevationProfile:route.elevationProfile||[],completedAt:route.completedAt,metadata:route.metadata||{}})),
  ];
  const pending=rows.filter(row=>typeof row.routeKey==="string"&&!knownKeys.has(row.routeKey));
  for(let index=0;index<pending.length;index+=8){
    const results=await Promise.all(pending.slice(index,index+8).map(body=>apiFetch("/api/routes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)})));
    if(results.some(response=>!response.ok&&response.status!==410))throw new Error("Legacy route sync failed");
  }
  if(!pending.length)return Array.isArray(current)?current:[];
  const response=await apiFetch("/api/routes",{cache:"no-store"});
  if(!response.ok)throw new Error("Route archive unavailable");
  const routes=await response.json() as SavedRoute[];
  return Array.isArray(routes)?routes:[];
}
const personalRouteDistance=(points:RoutePoint[])=>points.slice(1).reduce((total,point,index)=>{const previous=points[index];const rad=Math.PI/180;const dLat=(point.lat-previous.lat)*rad;const dLon=(point.lon-previous.lon)*rad;const a=Math.sin(dLat/2)**2+Math.cos(previous.lat*rad)*Math.cos(point.lat*rad)*Math.sin(dLon/2)**2;return total+6371*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a))},0);
const personalRouteElevation=(points:RoutePoint[])=>calculateElevationStats(points.map(point=>point.ele).filter((value):value is number=>typeof value==="number"));
const inferPersonalRouteType=(points:RoutePoint[]):RouteType=>{if(points.length<2)return "Tek yön";const direct=personalRouteDistance([points[0],points[points.length-1]]);const total=personalRouteDistance(points);return direct<=Math.max(.1,total*.03)?"Gidiş-dönüş":"Tek yön"};
const personalRoutePointDistanceMeters=(a:RoutePoint,b:RoutePoint)=>personalRouteDistance([a,b])*1000;
const personalRouteNearestPoint=(point:RoutePoint,route:RoutePoint[])=>{if(route.length<2)return{distance:route[0]?personalRoutePointDistanceMeters(point,route[0]):Number.POSITIVE_INFINITY,index:0};const latScale=111320,lonScale=latScale*Math.cos(point.lat*Math.PI/180);return route.slice(1).reduce((best,end,index)=>{const start=route[index],ax=(start.lon-point.lon)*lonScale,ay=(start.lat-point.lat)*latScale,bx=(end.lon-point.lon)*lonScale,by=(end.lat-point.lat)*latScale,dx=bx-ax,dy=by-ay;const t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/Math.max(.0001,dx*dx+dy*dy)));const distance=Math.hypot(ax+t*dx,ay+t*dy);return distance<best.distance?{distance,index:index+(t>.5?1:0)}:best},{distance:Number.POSITIVE_INFINITY,index:0})};
const personalRouteBearing=(from:RoutePoint,to:RoutePoint)=>{const rad=Math.PI/180;const y=Math.sin((to.lon-from.lon)*rad)*Math.cos(to.lat*rad);const x=Math.cos(from.lat*rad)*Math.sin(to.lat*rad)-Math.sin(from.lat*rad)*Math.cos(to.lat*rad)*Math.cos((to.lon-from.lon)*rad);return(Math.atan2(y,x)*180/Math.PI+360)%360};
const personalRouteHeadingDifference=(a:number,b:number)=>Math.abs(((a-b+540)%360)-180);

function PersonalRouteCompletionReport({route,language,onClose}:{route:PersonalRoutePlan;language:Language;onClose:()=>void}){
  const [notice,setNotice]=useState("");
  const [aerialOpen,setAerialOpen]=useState(false);
  const tr=language!=="en";
  const activity={walk:{icon:"🚶",tr:"Yürüyüş",en:"Walking"},run:{icon:"🏃",tr:"Koşu",en:"Running"},bike:{icon:"🚴",tr:"Bisiklet",en:"Cycling"}}[route.activity||"walk"];

  let participantPhoto="";
  let participantGender:ProfileGender="male";
  try{const storedProfile=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}");participantPhoto=String(storedProfile.photo||"");participantGender=normalizeProfileGender(storedProfile.gender)||"male"}catch{}
  const participantName=currentProfileName()||"Katılımcı";
  const aerialReport=personalRouteReplayReport(route,participantName,participantPhoto,participantGender);
  const {video:aerialVideo,preparing:aerialPreparing}=useAerialVideoPreparation(aerialReport,language,route.points.length>1);
  const stats=walkReportStatTexts(aerialReport,language);
  const saveOrShare=async()=>{const canvas=document.createElement("canvas"),width=1080,height=1920;canvas.width=width;canvas.height=height;const context=canvas.getContext("2d");if(!context)return;try{const map=await createReportMap(route.points);context.drawImage(map.canvas,0,0)}catch{context.fillStyle="#153c30";context.fillRect(0,0,width,height)}let avatar:HTMLImageElement|null=null;if(participantPhoto){try{avatar=new Image();avatar.crossOrigin="anonymous";avatar.src=participantPhoto;await avatar.decode()}catch{avatar=null}}const figure=await loadActivityFigure(route.activity||"walk",participantGender);drawReportOverlay(context,aerialReport.name,stats,route.activity||"walk",participantGender,figure,avatar,participantName);const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/png"));if(!blob)return;const file=new File([blob],`${route.name.trim().replace(/[\\/:*?\"<>|]+/g,"-")||"ConnectTrail-rota"}.png`,{type:"image/png"});if(navigator.share&&(!navigator.canShare||navigator.canShare({files:[file]}))){try{await navigator.share({title:route.name,text:tr?"ConnectTrail rota raporu":"ConnectTrail route report",files:[file]});setNotice(tr?"Resim kaydetme / gönderme menüsü açıldı":"Image save / share menu opened");return}catch(error){if((error as Error).name==="AbortError")return}}const url=URL.createObjectURL(file),link=document.createElement("a");link.href=url;link.download=file.name;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);setNotice(tr?"Rapor resmi kaydedildi":"Report image saved")};
  return <div className="personal-route-report" role="dialog" aria-modal="true" aria-label={tr?"Rota raporu":"Route report"}>
    <div className="personal-route-report-map"><RoutePlannerMap controlPoints={route.points.length>1?[route.points[0],route.points[route.points.length-1]]:route.points} routePoints={route.points} onChange={()=>{}} language={language} notify={setNotice} readOnly reportView showViewMode={false}/></div>
    <header><div><h2>{route.name}</h2><div className="personal-route-report-activity-figure" role="img" aria-label={`${participantGender==="female"?(tr?"Kadın":"Female"):(tr?"Erkek":"Male")} ${tr?activity.tr:activity.en}`}><ActivityFigure activity={route.activity||"walk"} gender={participantGender}/></div></div><div className="personal-route-report-corner-avatar" title={participantName}>{participantPhoto?<img src={participantPhoto} alt={`${participantName} profil fotoğrafı`}/>:<span>{participantName.split(" ").filter(Boolean).slice(0,2).map((part:string)=>part[0]).join("").toLocaleUpperCase("tr-TR")||"●"}</span>}</div></header>
    <div className="personal-route-report-stats" aria-label={tr?"Rota istatistikleri":"Route statistics"}>{stats.map(value=><strong key={value}>{value}</strong>)}</div>
    {notice&&<small className="personal-route-report-notice">{notice}</small>}
    <b className="personal-route-report-brand">ConnectTrail</b>
    <div className="personal-route-report-actions"><button type="button" className="aerial-replay-open" onClick={()=>setAerialOpen(true)}>{tr?"Kuşbakışı raporu aç":"Open aerial report"}</button><button type="button" onClick={onClose}>{tr?"Kapat":"Close"}</button><button type="button" className="primary" onClick={()=>void saveOrShare()}>{tr?"Resim olarak kaydet":"Save as image"}</button></div>
    {aerialOpen&&<AerialRouteReplay report={aerialReport} language={language} notify={setNotice} onClose={()=>setAerialOpen(false)} preparedVideo={aerialVideo} preparingPrepared={aerialPreparing}/>}
  </div>;
}

function ParticipantRoutesPanel({language,notify,openCreator=false,onCreatorOpened,onExit}:{language:Language;notify:(message:string)=>void;openCreator?:boolean;onCreatorOpened?:()=>void;onExit?:()=>void}){
  const [view,setView]=useState<"choose"|"plan">("choose");
  const [planMode,setPlanMode]=useState<"plan"|"record">("plan");
  const [activity,setActivity]=useState<PersonalRouteActivity>("walk");
  const [routes,setRoutes]=useState<PersonalRoutePlan[]>([]);
  const [completedRoute,setCompletedRoute]=useState<PersonalRoutePlan|null>(null);
  const walkStartFlowRef=useRef(false);
  const [nameDialogMode,setNameDialogMode]=useState<"planned"|"recorded"|null>(null);
  const [name,setName]=useState("");
  const [startName,setStartName]=useState("");
  const [endName,setEndName]=useState("");
  const [routeType,setRouteType]=useState<RouteType>("Tek yön");
  const [distance,setDistance]=useState("");
  const [hours,setHours]=useState("");
  const [minutes,setMinutes]=useState("");
  const [notes,setNotes]=useState("");
  const [plannedPoints,setPlannedPoints]=useState<RoutePoint[]>([]);
  const planTouchedRef=useRef(false);
  const planGeoTicketRef=useRef(0);
  const [planningStartLocation,setPlanningStartLocation]=useState<RoutePoint|null>(null);
  const [plannedRouteShape,setPlannedRouteShape]=useState<RoutePoint[]>([]);
  const [routeCalculating,setRouteCalculating]=useState(false);
  const [routeCalculationError,setRouteCalculationError]=useState("");
  const [routeNavigationActive,setRouteNavigationActive]=useState(false);
  const [routeNavigationPosition,setRouteNavigationPosition]=useState<RoutePoint|null>(null);
  const [routeNavigationHeading,setRouteNavigationHeading]=useState<number|null>(null);
  const [routeNavigationBearing,setRouteNavigationBearing]=useState<number|null>(null);
  const [recording,setRecording]=useState(false);
  const [paused,setPaused]=useState(false);
  const [recordedPoints,setRecordedPoints]=useState<RoutePoint[]>([]);
  const recordedPointsRef=useRef<RoutePoint[]>([]);
  const lastRecordingRenderAtRef=useRef(0);
  const lastBackgroundSyncAtRef=useRef(0);
  const [recordStartedAt,setRecordStartedAt]=useState<number|null>(null);
  const [elapsedSeconds,setElapsedSeconds]=useState(0);
  const watchRef=useRef<number|null>(null);
  const navigationWatchRef=useRef<number|null>(null);
  const navigationReachedStartRef=useRef(false);
  const navigationOrientationRef=useRef<((event:DeviceOrientationEvent)=>void)|null>(null);
  const navigationCompassHeadingRef=useRef<number|null>(null);
  const navigationCompassUpdatedAtRef=useRef(0);
  const timerRef=useRef<ReturnType<typeof setInterval>|null>(null);
  const lastTimerTickRef=useRef<number|null>(null);
  const recordSessionRef=useRef(0);
  const completedRecordingRef=useRef<{points:RoutePoint[];elapsedSeconds:number;startedAt:number|null}|null>(null);
  const wakeLockRef=useRef<{release:()=>Promise<void>;released?:boolean}|null>(null);
  const tr=language!=="en";
  const activityInfo={walk:{icon:"🚶",tr:"Yürüyüş",en:"Walking",speed:4.5},run:{icon:"🏃",tr:"Koşu",en:"Running",speed:8},bike:{icon:"🚴",tr:"Bisiklet",en:"Cycling",speed:18}} as const;
  const activeActivity=activityInfo[activity];
  const calculateRouteMetrics=(points:RoutePoint[],distanceKm:number,durationMinutes:number,routeActivity:PersonalRouteActivity)=>{const elevationGain=personalRouteElevation(points)?.gain||0;const averageSpeedKmh=Number((durationMinutes>0?distanceKm/(durationMinutes/60):activityInfo[routeActivity].speed).toFixed(1));return{averageSpeedKmh:Math.max(.1,Math.min(60,averageSpeedKmh)),difficulty:calculateRouteDifficulty(distanceKm,elevationGain,routeActivity),elevationGain}};
  const copy=tr?{
    eyebrow:"KİŞİSEL ROTALAR",title:"Rotalarım",intro:"Rotanı önceden planla veya yürürken GPS ile kaydet.",plan:"Rota planla",record:"Yürüyerek kaydet",drafts:"Taslaklarım ve kayıtlı rotalar",empty:"Henüz kaydettiğiniz bir rota yok.",routeName:"Rota adı",start:"Başlangıç",finish:"Bitiş",type:"Rota türü",distance:"Haritadan hesaplanan mesafe (km)",duration:"Tahmini süre",hour:"Saat",minute:"Dakika",notes:"Notlar",saveDraft:"Taslak kaydet",save:"Rotayı kaydet",cancel:"Vazgeç",gpsTitle:"GPS rota kaydı",gpsIntro:"Telefonun konum izniyle yürüdüğün yol, süre ve mesafe kaydedilir.",startGps:"Kaydı başlat",pause:"Duraklat",resume:"Devam et",finishGps:"Bitir ve kaydet",suggest:"Kulübe öner",suggested:"İncelemede",saved:"Kayıtlı",draft:"Taslak",planned:"Planlandı",recorded:"GPS kaydı",locationError:"Konum alınamadı. Telefonun konum iznini ve internet bağlantısını kontrol edin.",required:"Rota adıyla birlikte haritada başlangıç ve bitiş noktalarını belirleyin.",savedNotice:"Rota kişisel arşivinize kaydedildi.",suggestNotice:"Rota kulüp incelemesine gönderildi. Onaylanmadan etkinlik olarak yayımlanmaz.",gpsNeedName:"Kaydı kaydetmek için rota adını yazın.",gpsNeedPoint:"Henüz GPS noktası kaydedilmedi." 
  }:{
    eyebrow:"PERSONAL ROUTES",title:"My routes",intro:"Plan a route in advance or record it with GPS while walking.",plan:"Plan a route",record:"Record while walking",drafts:"Drafts and saved routes",empty:"You have not saved a route yet.",routeName:"Route name",start:"Start",finish:"Finish",type:"Route type",distance:"Distance calculated from map (km)",duration:"Estimated duration",hour:"Hours",minute:"Minutes",notes:"Notes",saveDraft:"Save draft",save:"Save route",cancel:"Cancel",gpsTitle:"GPS route recording",gpsIntro:"Your path, duration and distance are recorded with your phone's location permission.",startGps:"Start recording",pause:"Pause",resume:"Resume",finishGps:"Finish and save",suggest:"Suggest to club",suggested:"Under review",saved:"Saved",draft:"Draft",planned:"Planned",recorded:"GPS recording",locationError:"Location could not be obtained. Check your phone's location permission and connection.",required:"Enter a route name and set start and finish points on the map.",savedNotice:"The route was saved to your personal archive.",suggestNotice:"The route was sent for club review. It will not be published as an event until approved.",gpsNeedName:"Enter a route name to save the recording.",gpsNeedPoint:"No GPS point has been recorded yet."
  };
  useEffect(()=>{try{const stored=JSON.parse(appStorage.getItem(personalRouteStorageKey)||"[]") as PersonalRoutePlan[];if(Array.isArray(stored))setRoutes(stored)}catch{}let active=true;void syncLegacyRouteArchive(currentProfileName()||"Katılımcı").then(archived=>{if(!active)return;const remote=archived.filter(route=>route.status!=="deleted").map(routeToPersonalPlan).sort((a,b)=>new Date(b.updatedAt).getTime()-new Date(a.updatedAt).getTime());setRoutes(remote);appStorage.setItem(personalRouteStorageKey,JSON.stringify(remote));window.dispatchEvent(new Event("connecttrail-personal-routes-updated"))}).catch(()=>{});return()=>{active=false}},[]);
  useEffect(()=>{
    if(!navigator.geolocation)return;
    const ticket=++planGeoTicketRef.current;
    navigator.geolocation.getCurrentPosition(position=>{
      if(planTouchedRef.current||ticket!==planGeoTicketRef.current)return;
      const point={lat:position.coords.latitude,lon:position.coords.longitude,ele:position.coords.altitude??undefined};
      setPlanningStartLocation(point);
      setPlannedPoints(current=>current.length?current:[point]);
      setStartName(current=>current||(tr?"Mevcut konumum":"My current location"));
    },()=>{},{enableHighAccuracy:true,timeout:12000,maximumAge:10000});
    return ()=>{planGeoTicketRef.current+=1};
  },[tr]);
  useEffect(()=>()=>{if(watchRef.current!==null)navigator.geolocation?.clearWatch(watchRef.current);if(navigationWatchRef.current!==null)navigator.geolocation?.clearWatch(navigationWatchRef.current);if(navigationOrientationRef.current)window.removeEventListener("deviceorientation",navigationOrientationRef.current);if(timerRef.current)clearInterval(timerRef.current);void wakeLockRef.current?.release().catch(()=>{})},[]);
  const persist=(next:PersonalRoutePlan[])=>{setRoutes(next);appStorage.setItem(personalRouteStorageKey,JSON.stringify(next));window.dispatchEvent(new Event("connecttrail-personal-routes-updated"))};
  const addRoute=(item:PersonalRoutePlan)=>{let existing=routes;try{const stored=JSON.parse(appStorage.getItem(personalRouteStorageKey)||"[]") as PersonalRoutePlan[];if(Array.isArray(stored)&&stored.length){const merged=[...stored,...routes].filter((route,index,all)=>all.findIndex(candidate=>candidate.id===route.id)===index);existing=merged}}catch{}persist([item,...existing.filter(route=>route.id!==item.id)])};
  const routingControls=useMemo(()=>routeType==="Gidiş-dönüş"&&plannedPoints.length>1
    ? [...plannedPoints,plannedPoints[0]]
    : plannedPoints,[routeType,plannedPoints]);
  useEffect(()=>{if(routingControls.length<2){setPlannedRouteShape([]);setDistance("");setRouteCalculationError("");setRouteCalculating(false);return}const controller=new AbortController();const timer=setTimeout(async()=>{setRouteCalculating(true);setRouteCalculationError("");setPlannedRouteShape([]);try{const response=await apiFetch("/api/walking-route",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({points:routingControls,activity}),signal:controller.signal});const data=await response.json() as {points?:RoutePoint[];distanceKm?:number;durationSeconds?:number;error?:string};if(!response.ok||!data.points?.length)throw new Error(data.error||"route");setPlannedRouteShape(data.points);setDistance(Number(data.distanceKm||personalRouteDistance(data.points)).toFixed(2));const totalMinutes=Math.max(1,Math.round(Number(data.durationSeconds||0)/60));setHours(String(Math.floor(totalMinutes/60)));setMinutes(String(totalMinutes%60))}catch(error){if((error as Error).name!=="AbortError"){setPlannedRouteShape([]);setDistance("");setRouteCalculationError(tr?((error as Error).message === "Failed to fetch" ? "İnternet bağlantısını kontrol edip yeniden deneyin." : (error as Error).message === "route" ? "Rota servisi geçerli bir yanıt vermedi. Yeniden deneyin." : (error as Error).message):"Route calculation failed. Please check your connection and retry.")}}finally{if(!controller.signal.aborted)setRouteCalculating(false)}},550);return()=>{clearTimeout(timer);controller.abort()}},[routingControls,language,activity,tr]);
  const updatePlannedPoints=(next:RoutePoint[])=>{planTouchedRef.current=true;setPlannedPoints(next);if(next.length===0){setStartName("");setEndName("")}else{if(!startName)setStartName(tr?"Harita başlangıcı":"Map start");if(next.length>1&&!endName)setEndName(tr?"Harita bitişi":"Map finish")}};
  const resetForm=()=>{planTouchedRef.current=false;planGeoTicketRef.current+=1;setName("");setStartName("");setEndName("");setRouteType("Tek yön");setDistance("");setHours("");setMinutes("");setNotes("");setPlannedPoints([]);setPlanningStartLocation(null);setPlannedRouteShape([]);setRouteCalculationError("")};
  const savePlanned=async(status:"draft"|"saved")=>{if(!name.trim()){notify(copy.gpsNeedName);return}if(plannedPoints.length<2||plannedRouteShape.length<2||routeCalculating){notify(routeCalculating?(tr?`${activeActivity.tr} rotası hesaplanıyor · Lütfen bekleyin`:`${activeActivity.en} route is being calculated · Please wait`):(tr?"Haritada başlangıç ve bitiş noktalarını belirleyin.":"Set start and finish points on the map."));return}const now=new Date().toISOString();const id=Date.now();const distanceKm=Number(distance)||Number(personalRouteDistance(plannedRouteShape).toFixed(2));const durationMinutes=Math.max(1,(Number(hours)||0)*60+(Number(minutes)||0));const automatic=calculateRouteMetrics(plannedRouteShape,distanceKm,durationMinutes,activity);const item:PersonalRoutePlan={id,routeKey:"planner:"+id,name:name.trim(),mode:"planned",status,activity,startName:startName.trim()||(tr?"Harita başlangıcı":"Map start"),endName:endName.trim()||(tr?"Harita bitişi":"Map finish"),routeType:inferPersonalRouteType(plannedRouteShape),distanceKm,durationMinutes,averageSpeedKmh:automatic.averageSpeedKmh,difficulty:automatic.difficulty,notes:notes.trim(),points:plannedRouteShape,createdAt:now,updatedAt:now};try{const response=await apiFetch("/api/routes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...item,routeMode:item.mode,durationSeconds:durationMinutes*60,movingDurationSeconds:durationMinutes*60,stepCount:activity==="bike"?0:estimateSteps(distanceKm),elevationGainM:automatic.elevationGain,minElevationM:personalRouteElevation(plannedRouteShape)?.min||0,maxElevationM:personalRouteElevation(plannedRouteShape)?.max||0,maxSpeedKmh:automatic.averageSpeedKmh,guideName:currentProfileName(),points:plannedRouteShape.map(point=>[point.lon,point.lat,point.ele]),elevationProfile:plannedRouteShape.map(point=>point.ele).filter((value):value is number=>typeof value==="number"),completedAt:now})});if(!response.ok)throw new Error();const saved=routeToPersonalPlan(await response.json() as SavedRoute);addRoute(saved);if(status==="saved")setCompletedRoute(saved);setNameDialogMode(null);resetForm();if(status==="draft")onExit?.();notify(status==="saved"?(tr?"Rota kaydedildi · Rapor hazır":"Route saved · Report ready"):copy.savedNotice)}catch{notify(tr?"Rota sunucuya kaydedilemedi. Bağlantıyı kontrol edip tekrar deneyin.":"Route could not be saved to the server. Check the connection and try again.")}};
  const holdScreenAwake=async()=>{const wakeNavigator=navigator as Navigator&{wakeLock?:{request:(type:"screen")=>Promise<{release:()=>Promise<void>;released?:boolean}>}};if(document.visibilityState!=="visible"||wakeLockRef.current&&!wakeLockRef.current.released||!wakeNavigator.wakeLock)return;try{wakeLockRef.current=await wakeNavigator.wakeLock.request("screen")}catch{wakeLockRef.current=null}};
  const releaseScreenAwake=()=>{const lock=wakeLockRef.current;wakeLockRef.current=null;if(lock)void lock.release().catch(()=>{})};
  const enableRouteNavigationOrientation=async()=>{try{const orientation=window.DeviceOrientationEvent as typeof DeviceOrientationEvent&{requestPermission?:()=>Promise<"granted"|"denied">};if(orientation?.requestPermission&&await orientation.requestPermission()!=="granted")return;if(navigationOrientationRef.current)window.removeEventListener("deviceorientation",navigationOrientationRef.current);const handler=(event:DeviceOrientationEvent)=>{const iosHeading=(event as DeviceOrientationEvent&{webkitCompassHeading?:number}).webkitCompassHeading;const heading=typeof iosHeading==="number"?iosHeading:typeof event.alpha==="number"?360-event.alpha:null;if(heading!==null&&Number.isFinite(heading)){navigationCompassHeadingRef.current=heading;navigationCompassUpdatedAtRef.current=Date.now();setRouteNavigationHeading(heading)}};navigationOrientationRef.current=handler;window.addEventListener("deviceorientation",handler)}catch{navigationCompassHeadingRef.current=null}};
  const stopRouteNavigation=(announce=true)=>{if(navigationWatchRef.current!==null)navigator.geolocation?.clearWatch(navigationWatchRef.current);navigationWatchRef.current=null;if(navigationOrientationRef.current)window.removeEventListener("deviceorientation",navigationOrientationRef.current);navigationOrientationRef.current=null;navigationCompassHeadingRef.current=null;navigationCompassUpdatedAtRef.current=0;navigationReachedStartRef.current=false;setRouteNavigationActive(false);setRouteNavigationPosition(null);setRouteNavigationHeading(null);setRouteNavigationBearing(null);releaseScreenAwake();if(announce)notify(tr?"Rota yönlendirmesi durduruldu":"Route guidance stopped")};
  const startRouteNavigation=()=>{if(plannedRouteShape.length<2||routeCalculating){notify(routeCalculating?(tr?"Rota hesaplanıyor · Lütfen bekleyin":"Route is being calculated · Please wait"):(tr?"Önce başlangıç ve bitiş noktalarını belirleyin":"Set the start and finish points first"));return}if(!navigator.geolocation){notify(copy.locationError);return}if(navigationWatchRef.current!==null)navigator.geolocation.clearWatch(navigationWatchRef.current);navigationReachedStartRef.current=false;setRouteNavigationPosition(null);setRouteNavigationHeading(null);setRouteNavigationBearing(personalRouteBearing(plannedRouteShape[0],plannedRouteShape[Math.min(plannedRouteShape.length-1,3)]));setRouteNavigationActive(true);void enableRouteNavigationOrientation();void holdScreenAwake();navigationWatchRef.current=navigator.geolocation.watchPosition(position=>{const point={lat:position.coords.latitude,lon:position.coords.longitude,ele:position.coords.altitude??undefined};setRouteNavigationPosition(point);const gpsHeading=position.coords.heading;if(Date.now()-navigationCompassUpdatedAtRef.current>1500&&(position.coords.speed??0)>=.8&&typeof gpsHeading==="number"&&Number.isFinite(gpsHeading))setRouteNavigationHeading(gpsHeading);const startDistance=personalRoutePointDistanceMeters(point,plannedRouteShape[0]);if(!navigationReachedStartRef.current&&startDistance>35){setRouteNavigationBearing(personalRouteBearing(point,plannedRouteShape[0]));return}navigationReachedStartRef.current=true;const nearest=personalRouteNearestPoint(point,plannedRouteShape);const lookAhead=plannedRouteShape[Math.min(plannedRouteShape.length-1,nearest.index+Math.max(2,Math.round(plannedRouteShape.length*.015)))];setRouteNavigationBearing(personalRouteBearing(point,lookAhead))},()=>{stopRouteNavigation(false);notify(copy.locationError)},{enableHighAccuracy:true,maximumAge:1500,timeout:15000})};
  const startElapsedTimer=()=>{lastTimerTickRef.current=Date.now();if(timerRef.current)clearInterval(timerRef.current);timerRef.current=setInterval(()=>{const now=Date.now(),previous=lastTimerTickRef.current||now;lastTimerTickRef.current=now;setElapsedSeconds(value=>value+Math.max(1,Math.round((now-previous)/1000)))},1000)};
  const publishRecordedPoints=()=>{const now=Date.now();if(now-lastRecordingRenderAtRef.current>=2500){setRecordedPoints(recordedPointsRef.current);lastRecordingRenderAtRef.current=now}};
  const readActiveRecording=()=>{try{return JSON.parse(appStorage.getItem(activePersonalRouteRecordingKey)||"null") as {points?:RoutePoint[];startedAt?:number;paused?:boolean;savedAt?:number;elapsedSeconds?:number}|null}catch{return null}};
  const syncStoredRecordingPoints=()=>{const saved=readActiveRecording();if(Array.isArray(saved?.points)&&saved.points.length>=recordedPointsRef.current.length&&JSON.stringify(saved.points)!==JSON.stringify(recordedPointsRef.current)){recordedPointsRef.current=saved.points;return true}return false};
  const writeActiveRecordingPoints=()=>{try{const saved=readActiveRecording();if(!saved?.startedAt)return;appStorage.setItem(activePersonalRouteRecordingKey,JSON.stringify({...saved,points:recordedPointsRef.current,savedAt:Date.now()}))}catch{/* Arka plan kaydı bu cihazda saklanamadı. */}};
  const beginWatch=()=>{if(!navigator.geolocation){notify(copy.locationError);return}if(watchRef.current!==null)navigator.geolocation.clearWatch(watchRef.current);const session=recordSessionRef.current;watchRef.current=navigator.geolocation.watchPosition(position=>{if(session!==recordSessionRef.current)return;const point={lat:position.coords.latitude,lon:position.coords.longitude,ele:position.coords.altitude??undefined};syncStoredRecordingPoints();const current=recordedPointsRef.current;const last=current.at(-1);if(last&&Math.abs(last.lat-point.lat)<.00002&&Math.abs(last.lon-point.lon)<.00002){publishRecordedPoints();return}recordedPointsRef.current=compactLiveRoutePoints([...current,point]);writeActiveRecordingPoints();publishRecordedPoints()},()=>{if(session!==recordSessionRef.current)return;stopHardware();appStorage.removeItem(activePersonalRouteRecordingKey);notify(copy.locationError)},{enableHighAccuracy:true,maximumAge:3000,timeout:15000})};
  const startRecording=()=>{stopHardware();appStorage.removeItem(activePersonalRouteRecordingKey);const startedAt=Date.now();recordedPointsRef.current=[];lastRecordingRenderAtRef.current=0;appStorage.setItem(activePersonalRouteRecordingKey,JSON.stringify({points:[],elapsedSeconds:0,startedAt,activity,paused:false,savedAt:startedAt}));completedRecordingRef.current=null;setRecordedPoints([]);setElapsedSeconds(0);setRecordStartedAt(startedAt);setRecording(true);setPaused(false);beginWatch();void startConnectTrailBackgroundTracking(startedAt,"personal");startElapsedTimer();void holdScreenAwake()};
  const togglePause=()=>{if(paused){setPaused(false);beginWatch();if(recordStartedAt)void startConnectTrailBackgroundTracking(recordStartedAt,"personal");startElapsedTimer();void holdScreenAwake()}else{setPaused(true);void stopConnectTrailBackgroundTracking();if(watchRef.current!==null)navigator.geolocation.clearWatch(watchRef.current);watchRef.current=null;if(timerRef.current)clearInterval(timerRef.current);timerRef.current=null;lastTimerTickRef.current=null;releaseScreenAwake()}};
  const stopHardware=()=>{recordSessionRef.current+=1;void stopConnectTrailBackgroundTracking();if(watchRef.current!==null)navigator.geolocation?.clearWatch(watchRef.current);watchRef.current=null;if(timerRef.current)clearInterval(timerRef.current);timerRef.current=null;lastTimerTickRef.current=null;releaseScreenAwake();setRecording(false);setPaused(false)};
  const beginWatchRef=useRef(beginWatch); beginWatchRef.current=beginWatch;
  useEffect(()=>{try{const saved=JSON.parse(appStorage.getItem(activePersonalRouteRecordingKey)||"null") as {points?:RoutePoint[];elapsedSeconds?:number;startedAt?:number;activity?:PersonalRouteActivity;paused?:boolean;savedAt?:number}|null;if(!saved?.startedAt||!Array.isArray(saved.points))return;const shouldResume=!saved.paused;const recoveredElapsed=Math.max(0,Number(saved.elapsedSeconds)||0)+(shouldResume&&saved.savedAt?Math.max(0,Math.floor((Date.now()-saved.savedAt)/1000)):0);recordedPointsRef.current=saved.points;setRecordedPoints(saved.points);setElapsedSeconds(recoveredElapsed);setRecordStartedAt(saved.startedAt);setActivity(saved.activity||"walk");setPlanMode("record");setView("plan");setPaused(Boolean(saved.paused));setRecording(shouldResume);if(shouldResume){beginWatchRef.current();void startConnectTrailBackgroundTracking(saved.startedAt,"personal");startElapsedTimer();void holdScreenAwake()}}catch{}},[]);
  useEffect(()=>{const syncBackgroundRecording=(force=false)=>{const now=Date.now();if(!force&&now-lastBackgroundSyncAtRef.current<5000)return;lastBackgroundSyncAtRef.current=now;try{const saved=JSON.parse(appStorage.getItem(activePersonalRouteRecordingKey)||"null") as {points?:RoutePoint[];elapsedSeconds?:number;startedAt?:number;savedAt?:number}|null;if(!saved?.startedAt||!Array.isArray(saved.points))return;let pointsChanged=false;if(saved.points.length>=recordedPointsRef.current.length&&JSON.stringify(saved.points)!==JSON.stringify(recordedPointsRef.current)){recordedPointsRef.current=saved.points;pointsChanged=true}if(pointsChanged)publishRecordedPoints();setRecordStartedAt(current=>current||saved.startedAt!);if(saved.savedAt)setElapsedSeconds(current=>Math.max(current,Math.max(0,Math.floor((Date.now()-saved.startedAt!)/1000))))}catch{}};const onLocation=()=>syncBackgroundRecording();const onVisibility=()=>{if(document.visibilityState==="visible")syncBackgroundRecording(true)};syncBackgroundRecording(true);window.addEventListener("connecttrail-background-location",onLocation);document.addEventListener("visibilitychange",onVisibility);return()=>{window.removeEventListener("connecttrail-background-location",onLocation);document.removeEventListener("visibilitychange",onVisibility)}},[]);
  const elapsedSecondsRef=useRef(elapsedSeconds); elapsedSecondsRef.current=elapsedSeconds;
  useEffect(()=>{if(recordStartedAt===null||(!recording&&!paused))return;const persistRecording=()=>{try{const stored=JSON.parse(appStorage.getItem(activePersonalRouteRecordingKey)||"null") as {points?:RoutePoint[]}|null;if(Array.isArray(stored?.points)&&stored.points.length>=recordedPointsRef.current.length&&JSON.stringify(stored.points)!==JSON.stringify(recordedPointsRef.current))recordedPointsRef.current=stored.points;appStorage.setItem(activePersonalRouteRecordingKey,JSON.stringify({points:recordedPointsRef.current,elapsedSeconds:Math.max(elapsedSecondsRef.current,Math.floor((Date.now()-recordStartedAt)/1000)),startedAt:recordStartedAt,activity,paused,savedAt:Date.now()}))}catch{}};persistRecording();const timer=window.setInterval(persistRecording,10000);window.addEventListener("pagehide",persistRecording);return()=>{window.clearInterval(timer);window.removeEventListener("pagehide",persistRecording);persistRecording()}},[recordStartedAt,recording,paused,activity]);
  useEffect(()=>{const resumeVisibleRecording=()=>{if(document.visibilityState==="visible"&&recording&&!paused){beginWatchRef.current();if(!timerRef.current)startElapsedTimer();void holdScreenAwake()}};document.addEventListener("visibilitychange",resumeVisibleRecording);return()=>document.removeEventListener("visibilitychange",resumeVisibleRecording)},[recording,paused]);
  const saveRecording=async()=>{if(!name.trim()){notify(copy.gpsNeedName);return}const completed=completedRecordingRef.current;let finalPoints=completed?.points||recordedPointsRef.current;if(finalPoints.length>1&&finalPoints.length<=5000&&finalPoints.filter(point=>Number.isFinite(point.ele)).length<2){try{const response=await apiFetch("/api/route-elevation",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({points:finalPoints.map(point=>({lat:point.lat,lon:point.lon}))})});if(response.ok){const data=await response.json() as {elevations?:number[]};if(data.elevations?.length===finalPoints.length&&data.elevations.every(Number.isFinite))finalPoints=finalPoints.map((point,index)=>({...point,ele:data.elevations![index]}))}}catch{}}const finalElapsed=completed?.elapsedSeconds??elapsedSeconds;const finalStartedAt=completed?.startedAt??recordStartedAt;if(finalPoints.length===0){notify(copy.gpsNeedPoint);return}stopHardware();const now=new Date().toISOString();const distanceKm=Number(personalRouteDistance(finalPoints).toFixed(2));const durationMinutes=Math.max(1,Math.round(finalElapsed/60));const id=Date.now();const automatic=calculateRouteMetrics(finalPoints,distanceKm,durationMinutes,activity);const item:PersonalRoutePlan={id,routeKey:"planner:"+id,name:name.trim(),mode:"recorded",status:"saved",activity,startName:startName.trim()||(tr?"GPS başlangıcı":"GPS start"),endName:endName.trim()||(tr?"GPS bitişi":"GPS finish"),routeType:inferPersonalRouteType(finalPoints),distanceKm,durationMinutes,averageSpeedKmh:automatic.averageSpeedKmh,difficulty:automatic.difficulty,notes:notes.trim(),points:finalPoints,createdAt:finalStartedAt?new Date(finalStartedAt).toISOString():now,updatedAt:now};try{const response=await apiFetch("/api/routes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...item,routeMode:item.mode,durationSeconds:durationMinutes*60,movingDurationSeconds:durationMinutes*60,stepCount:activity==="bike"?0:estimateSteps(distanceKm),elevationGainM:personalRouteElevation(finalPoints)?.gain||0,minElevationM:personalRouteElevation(finalPoints)?.min||0,maxElevationM:personalRouteElevation(finalPoints)?.max||0,guideName:currentProfileName(),points:finalPoints.map(point=>[point.lon,point.lat,point.ele]),elevationProfile:finalPoints.map(point=>point.ele).filter((value):value is number=>typeof value==="number"),completedAt:item.createdAt})});if(!response.ok)throw new Error();const saved=routeToPersonalPlan(await response.json() as SavedRoute);addRoute(saved);setCompletedRoute(saved);completedRecordingRef.current=null;setNameDialogMode(null);resetForm();recordedPointsRef.current=[];setRecordedPoints([]);setElapsedSeconds(0);setRecordStartedAt(null);setPlanMode("plan");appStorage.removeItem(activePersonalRouteRecordingKey);notify(tr?"GPS kaydı bulut arşivine kaydedildi · Rapor hazır":"GPS recording saved to your cloud archive · Report ready")}catch{notify(tr?"GPS kaydı sunucuya kaydedilemedi. Bağlantıyı kontrol edin; kayıt bu ekranda bekliyor.":"GPS route could not be saved to the server. Check your connection; the recording is still available here.")}};
  const requestPlannedName=()=>{if(plannedPoints.length<2){notify(tr?"Haritada başlangıç ve bitiş noktalarını belirleyin.":"Set start and finish points on the map.");return}setName("");setNameDialogMode("planned")};
  const requestRecordedName=()=>{syncStoredRecordingPoints();const finalPoints=recordedPointsRef.current;if(finalPoints.length===0){notify(copy.gpsNeedPoint);return}completedRecordingRef.current={points:[...finalPoints],elapsedSeconds,startedAt:recordStartedAt};stopHardware();appStorage.removeItem(activePersonalRouteRecordingKey);recordedPointsRef.current=[];setRecordedPoints([]);setElapsedSeconds(0);setRecordStartedAt(null);setName("");setNameDialogMode("recorded")};
  const cancelNameDialog=()=>{if(nameDialogMode==="recorded"){completedRecordingRef.current=null;setRecordedPoints([]);setElapsedSeconds(0);setRecordStartedAt(null);setPlanMode("record")}setNameDialogMode(null)};
  const beginActivity=(next:PersonalRouteActivity)=>{setActivity(next);setPlanMode("plan");setView("plan");planTouchedRef.current=false;const ticket=++planGeoTicketRef.current;setPlannedPoints([]);setPlanningStartLocation(null);setStartName("");setEndName("");if(!navigator.geolocation){notify(copy.locationError);return}navigator.geolocation.getCurrentPosition(position=>{if(planTouchedRef.current||ticket!==planGeoTicketRef.current)return;const point={lat:position.coords.latitude,lon:position.coords.longitude,ele:position.coords.altitude??undefined};setPlanningStartLocation(point);setPlannedPoints(current=>current.length?current:[point]);setStartName(current=>current||(tr?"Mevcut konumum":"My current location"));notify(tr?"Mevcut konumunuz başlangıç noktası olarak ayarlandı":"Your current location was set as the start")},()=>{if(planTouchedRef.current||ticket!==planGeoTicketRef.current)return;notify(tr?"Konum alınamadı · Başlangıç noktasını haritadan seçebilirsiniz":"Location could not be obtained · You can pick the start point on the map")},{enableHighAccuracy:true,timeout:12000,maximumAge:10000})};
  const elapsed=`${String(Math.floor(elapsedSeconds/3600)).padStart(2,"0")}:${String(Math.floor(elapsedSeconds%3600/60)).padStart(2,"0")}:${String(elapsedSeconds%60).padStart(2,"0")}`;
  // The last GPS sample is the current position, not the finish until recording ends.
  const recordedDisplayPoints=useMemo(()=>liveRouteDisplayPoints(recordedPoints),[recordedPoints]);
  const recordedMarkers=recordedPoints.length?[recordedPoints[0]]:[];
  const recordingBearing=(()=>{const last=recordedPoints.at(-1);if(!last)return null;for(let index=recordedPoints.length-2;index>=0;index--){if(personalRoutePointDistanceMeters(recordedPoints[index],last)>=12)return personalRouteBearing(recordedPoints[index],last)}return null})();
  const recordedDistance=personalRouteDistance(recordedPoints).toLocaleString(tr?"tr-TR":"en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
  const activeElevation=personalRouteElevation(planMode==="record"?recordedPoints:plannedRouteShape);
  const activeDifficulty=calculateRouteDifficulty(planMode==="record"?personalRouteDistance(recordedPoints):Number(distance)||personalRouteDistance(plannedRouteShape),activeElevation?.gain||0,activity);
  const activeDifficultyLabel=tr?activeDifficulty:activeDifficulty==="Kolay"?"Easy":activeDifficulty==="Orta"?"Moderate":"Hard";
  const completedRecording=completedRecordingRef.current;
  const namingPoints=nameDialogMode==="recorded"?(completedRecording?.points||recordedPoints):plannedRouteShape;
  useEffect(()=>{if(!openCreator)return;walkStartFlowRef.current=true;setPlanMode("plan");setView("choose");onCreatorOpened?.()},[openCreator,onCreatorOpened]);
  const closeRouteCreator=()=>{if(routeNavigationActive)stopRouteNavigation(false);stopHardware();setRecordedPoints([]);setElapsedSeconds(0);resetForm();setPlanMode("plan");walkStartFlowRef.current=false;setCompletedRoute(null);onExit?.()};
  const closeCompletionReport=()=>{walkStartFlowRef.current=false;setCompletedRoute(null);onExit?.()};
  return <section className="participant-profile-panel personal-routes-panel route-plan-fullscreen"><p className="eyebrow">{copy.eyebrow}</p><h1>{copy.title}</h1><p className="panel-desc">{copy.intro}</p>
    {view==="choose"&&<div className="activity-choice-screen" role="dialog" aria-modal="true" aria-labelledby="activity-choice-title">
      <header><button type="button" className="activity-choice-back" onClick={()=>onExit?.()} aria-label={tr?"Ana sayfaya dön":"Back to home"}>&lt;</button><h1 id="activity-choice-title">{tr?"AKTİVİTELER":"ACTIVITIES"}</h1></header>
      <div className="activity-choice-list">
        {(["walk","run","bike"] as PersonalRouteActivity[]).map(item=>{
          const labels=item==="walk"?(tr?["YÜRÜYÜŞ","Yürüyüşe Başla","Adım Sayar & Rota"]:["WALKING","Start walking","Pedometer & Route"]):item==="run"?(tr?["KOŞU","Koşuya Başla","Hız & Rota Takibi"]:["RUNNING","Start running","Pace & Route tracking"]):(tr?["BİSİKLET","Sürüşe Başla","Rota & Hız Ölçer"]:["CYCLING","Start cycling","Route & Speedometer"]);
          return <button type="button" key={item} className={`activity-choice-card ${item}`} onClick={()=>beginActivity(item)}>
            <span className="activity-choice-art" aria-hidden="true"><ActivityFigure activity={item} gender="male"/></span>
            <span className="activity-choice-copy"><strong>{labels[0]}</strong><b>{labels[1]}</b><small>{labels[2]}</small></span>
            <span className="activity-choice-arrow" aria-hidden="true">›</span>
          </button>;
        })}
      </div>
    </div>}
    {view==="plan"&&<><RoutePlannerMap controlPoints={planMode==="record"?recordedMarkers:plannedPoints} routePoints={planMode==="record"?recordedDisplayPoints:plannedRouteShape} onChange={planMode==="record"||routeNavigationActive?()=>{}:updatePlannedPoints} language={language} notify={notify} tracking={planMode==="record"||routeNavigationActive} trackingActivity={activity} showViewMode={false} followPoint={planMode==="record"&&recordedPoints.length?recordedPoints[recordedPoints.length-1]:routeNavigationActive?(routeNavigationPosition||plannedRouteShape[0]||null):planMode==="plan"?planningStartLocation:null} navigationActive={routeNavigationActive||(planMode==="record"&&recordingBearing!==null)} navigationHeading={routeNavigationActive?routeNavigationHeading:recordingBearing} navigationBearing={routeNavigationActive?routeNavigationBearing:null}/>{planMode==="plan"&&routeCalculating&&<div className="walking-route-status calculating"><span>⌁</span><b>{tr?`${activeActivity.tr} yolu hesaplanıyor…`:`Calculating ${activeActivity.en.toLowerCase()} route…`}</b></div>}{planMode==="plan"&&routeCalculationError&&<div className="walking-route-status error"><span>!</span><b>{routeCalculationError}</b></div>}</>}
    {view==="plan"&&<><div className="route-plan-topbar"><button type="button" onClick={closeRouteCreator} aria-label={tr?"Çıkış":"Exit"}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M15 8l4 4-4 4"/><path d="M19 12H9"/></svg></button><strong><span>{activeActivity.icon}</span> {tr?activeActivity.tr:activeActivity.en}</strong></div><div className="route-plan-mode-picker"><button type="button" className={planMode==="plan"?"active":""} disabled={recording||routeNavigationActive} onClick={()=>setPlanMode("plan")}>{tr?"Haritada rota oluştur":"Plan on map"}</button><button type="button" className={planMode==="record"?"active":""} disabled={routeNavigationActive} onClick={()=>setPlanMode("record")}>{tr?"Sıfırdan GPS kaydı":"Start GPS from scratch"}</button></div><div className="route-plan-metrics" aria-live="polite"><span><small>{tr?"Mesafe":"Distance"}</small><b>{planMode==="record"?recordedDistance:(distance||"0.00")} km</b></span><span><small>{tr?"Süre":"Duration"}</small><b>{planMode==="record"?elapsed:`${Number(hours)||0} ${tr?"sa":"h"} ${Number(minutes)||0} ${tr?"dk":"min"}`}</b></span>{(activeElevation||planMode==="plan"&&plannedRouteShape.length>1)&&<span><small>{tr?"İrtifa":"Elevation"}</small><b>{activeElevation?`${activeElevation.min}–${activeElevation.max} m`:(tr?"Veri alınamadı":"Unavailable")}</b></span>}<span title={tr?"Mesafe, toplam tırmanış ve km başına tırmanışla hesaplanır":"Calculated from distance, total ascent and ascent per kilometre"}><small>{tr?"Zorluk":"Difficulty"}</small><b>{activeDifficultyLabel}</b></span></div>{planMode==="plan"&&!routeNavigationActive&&plannedRouteShape.length>1&&!routeCalculating&&<button type="button" className="route-start-floating" onClick={startRouteNavigation} aria-label={tr?"Rotayı başlat":"Start route"} title={tr?"Rotayı başlat":"Start route"}>▶</button>}<div className="route-plan-bottom-actions">{planMode==="plan"?(routeNavigationActive?<><button type="button" className="route-navigation-stop" onClick={()=>stopRouteNavigation()}>{tr?"Rotayı durdur":"Stop route"}</button><button type="button" className="primary" onClick={requestPlannedName}>{tr?"Rotayı kaydet":"Save route"}</button></>:<button type="button" className="primary" disabled={plannedRouteShape.length<2||routeCalculating} onClick={requestPlannedName}>{tr?"Rotayı kaydet":"Save route"}</button>):!recording&&recordedPoints.length===0?<button type="button" className="primary gps-record-button" onClick={startRecording}>◎ {copy.startGps}</button>:<><button type="button" onClick={togglePause}>{paused?`▶ ${copy.resume}`:`Ⅱ ${copy.pause}`}</button><button type="button" className="primary" onClick={requestRecordedName}>✓ {copy.finishGps}</button></>}</div></>}
    {completedRoute&&<PersonalRouteCompletionReport route={completedRoute} language={language} onClose={closeCompletionReport}/>}
    {nameDialogMode&&createPortal(<div className="route-name-dialog" role="dialog" aria-modal="true" aria-labelledby="route-name-title"><div><span>{activeActivity.icon}</span><h2 id="route-name-title">{tr?"Rotaya ad ver":"Name your route"}</h2><label>{copy.routeName}<input autoFocus value={name} maxLength={80} onChange={event=>setName(event.target.value)} onKeyDown={event=>{if(event.key==="Enter"&&name.trim()&&(nameDialogMode!=="planned"||(plannedRouteShape.length>1&&!routeCalculating))){if(nameDialogMode==="planned")savePlanned("saved");else saveRecording();}}} placeholder={tr?"Örn. Ballıkayalar rotası":"e.g. Ballıkayalar route"}/></label><small>{nameDialogMode==="planned"&&(routeCalculating||plannedRouteShape.length<2)?<b>{routeCalculationError||(tr?`${activeActivity.tr} yolu hesaplanıyor…`:`Calculating ${activeActivity.en.toLowerCase()} route…`)}</b>:<>{tr?"Algılanan tür":"Detected type"}: <b>{inferPersonalRouteType(nameDialogMode==="planned"?plannedRouteShape:namingPoints)}</b></>}</small><div className="route-name-actions"><button type="button" onClick={cancelNameDialog}>{copy.cancel}</button><button type="button" className="primary" disabled={!name.trim()||(nameDialogMode==="planned"&&(plannedRouteShape.length<2||routeCalculating))} onClick={()=>nameDialogMode==="planned"?savePlanned("saved"):saveRecording()}>{tr?"Kaydet":"Save"}</button></div></div></div>,document.body)}
    {view==="plan"&&<div className="route-builder"><div className="route-builder-preview"><span className="route-preview-start">A</span><i/><span className="route-preview-finish">B</span><b>{tr?"Planlama önizlemesi":"Planning preview"}</b></div><div className="route-builder-form"><label>{copy.routeName}<input value={name} onChange={e=>setName(e.target.value)} /></label><div className="two"><label>{copy.start}<input value={startName} onChange={e=>setStartName(e.target.value)}/></label><label>{copy.finish}<input value={endName} onChange={e=>setEndName(e.target.value)}/></label></div><div className="two"><label>{copy.type}<select value={routeType} onChange={e=>{const next=e.target.value as RouteType;setRouteType(next);if(next==="Gidiş-dönüş")setEndName(tr?"Başlangıç noktasına dönüş":"Return to start");else setEndName("")}}><option>Tek yön</option><option>Gidiş-dönüş</option></select></label><label>{copy.distance}<input inputMode="decimal" value={distance} onChange={e=>setDistance(e.target.value)}/></label></div><div className="route-duration-fields"><span>{copy.duration}</span><label>{copy.hour}<input inputMode="numeric" maxLength={2} value={hours} onChange={e=>setHours(e.target.value.replace(/\D/g,"").slice(0,2))}/></label><label>{copy.minute}<input inputMode="numeric" maxLength={2} value={minutes} onChange={e=>setMinutes(String(Math.min(59,Number(e.target.value.replace(/\D/g,"")))) )}/></label></div><label>{copy.notes}<textarea value={notes} onChange={e=>setNotes(e.target.value)}/></label><div className="route-builder-actions"><button onClick={()=>{resetForm();onExit?.()}}>{copy.cancel}</button><button onClick={()=>savePlanned("draft")}>{copy.saveDraft}</button><button className="primary" onClick={()=>savePlanned("saved")}>{copy.save}</button></div></div></div>}
  </section>
}

type ClubProfileTab = "password" | "assistants" | "club-info" | "social" | "performance" | "guides" | "notifications" | "security";
type ParticipantProfilePanel = "details" | "history" | "routes" | "notifications" | "privacy" | "legal" | null;
type LegalPanel = "terms" | "privacy" | "kvkk" | "consent" | "data" | null;
type SecurityPanel = "admins" | "login" | "location" | "sessions" | null;
type AdminRole = "manager" | "assistant";
type Guide = { name:string; phone:string; email?:string; pending:boolean; identity?:string; photo?:string; invitationStatus?:"pending"|"accepted"|"rejected"; profileSynced?:boolean; clubMemberOnly?:boolean; guideEligible?:boolean; userId?:string };

const guideProfiles: Record<string,{identity:string;photo:string}> = {};

type RouteStatIconName="distance"|"time"|"steps"|"speed"|"elevation"|"difficulty"|"direction";
function RouteStatIcon({name}:{name:RouteStatIconName}){
  const icon=name==="distance"?<><circle cx="5" cy="17" r="2"/><circle cx="19" cy="7" r="2"/><path d="M7 17c4 0 2-9 10-10"/></>:name==="time"?<><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></>:name==="steps"?<><path d="M8 4c1.5 1 1.5 3.5 1.5 5.5 0 1.5 1 2.2 2.5 3 1.8.9 3 2 3 4.5V19H6c-.6-2.7.2-5 1.3-7.2C8.2 9.7 7 6.8 8 4Z"/><path d="M6 19h10"/></>:name==="speed"?<><path d="M5 17a8 8 0 1 1 14 0"/><path d="m12 14 4-4"/></>:name==="elevation"?<><path d="M3 19 10 8l4 6 2-3 5 8Z"/></>:name==="difficulty"?<><circle cx="12" cy="9" r="5"/><path d="m9 14-1 6 4-2 4 2-1-6"/></>:<><path d="M4 12h15M14 6l6 6-6 6"/></>;
  return <span className="route-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{icon}</svg></span>;
}

function Profile({role,language,canManageClub,notify,onChangePassword,initialParticipantPanel,onInitialPanelConsumed}:{role:Role;language:Language;canManageClub:boolean;onSwitchView:(role:Role)=>void;notify:(s:string)=>void;onChangePassword:(newPassword:string)=>Promise<void>;initialParticipantPanel?:ParticipantProfilePanel|null;onInitialPanelConsumed?:()=>void}) {
  const [participantPanel,setParticipantPanel]=useState<ParticipantProfilePanel>(initialParticipantPanel||null);
  useEffect(()=>{if(role!=="club"&&initialParticipantPanel){setParticipantPanel(initialParticipantPanel);onInitialPanelConsumed?.()}},[initialParticipantPanel,role,onInitialPanelConsumed]);
  const accountPhoto=useAccountPhoto();
  const [participantProfile,setParticipantProfile]=useState({name:"",countryCode:"TR",phone:"",phoneNational:"",identity:"",email:"",photo:"",gender:"",genderPending:false,updatedAt:"",genderUpdatedAt:""});
  const [participantAlerts,setParticipantAlerts]=useState({event:true,club:true,safety:true});
  const [legalPanel,setLegalPanel]=useState<LegalPanel>(null);
  const [consents,setConsents]=useState({liveLocation:true,backgroundLocation:true,health:false,clubSharing:true,promotional:false,whatsapp:false});
  const [deleteAccountConfirm,setDeleteAccountConfirm]=useState(false);
  const [profileTab,setProfileTab]=useState<ClubProfileTab|null>(null);
  useEffect(()=>{
    if(role!=="club"||!profileTab)return;
    const frame=window.requestAnimationFrame(()=>{
      const panel=document.querySelector<HTMLElement>(".club-profile-page > .profile-panel");
      panel?.scrollIntoView({behavior:"smooth",block:"start"});
    });
    return()=>window.cancelAnimationFrame(frame);
  },[role,profileTab]);
  const [clubImage,setClubImage]=useState("");
  const [clubProfile,setClubProfile]=useState<ClubProfile>({name:"",description:"",phone:"",phoneCountryCode:"TR",phoneNational:"",email:"",country:"",province:"",district:"",instagram:"",facebook:""});
  const [clubProfileSaveError,setClubProfileSaveError]=useState("");
  const linkedClubName=useClubName();
  const savedClubNameRef=useRef(defaultClubName);
  const [socialEvents,setSocialEvents]=useState<ManagedEvent[]>([]);
  const [socialEventId,setSocialEventId]=useState<number|null>(null);
  const [socialFormat,setSocialFormat]=useState<"story"|"post">("story");
  const [socialPoster,setSocialPoster]=useState("");
  const [selectedPosterPhotoIds,setSelectedPosterPhotoIds]=useState<string[]>([]);
  const [posterBusy,setPosterBusy]=useState(false);
  const [guides,setGuides]=useState<Guide[]>([]);
  const [memberUpdates,setMemberUpdates]=useState<{id:number;name:string;message:string;updatedAt:string}[]>([]);
  const [clubNotificationPreferences,setClubNotificationPreferences]=useState({eventApplication:true,attendanceChange:true,safetyAlerts:true,routeSummary:true});
  const clubNotificationPreferencesKey=()=>`patikayolcusu-club-notification-preferences:${activeClubId()||"default"}`;
  const updateClubNotificationPreference=(key:keyof typeof clubNotificationPreferences,value:boolean)=>{const next={...clubNotificationPreferences,[key]:value};setClubNotificationPreferences(next);appStorage.setItem(clubNotificationPreferencesKey(),JSON.stringify(next));notify("Bildirim tercihi kaydedildi")};
  const [addUserOpen,setAddUserOpen]=useState(false);
  const [newUserName,setNewUserName]=useState("");
  const [newUserEmail,setNewUserEmail]=useState("");
  const [newUserCountryCode,setNewUserCountryCode]=useState("TR");
  const [newUserPhone,setNewUserPhone]=useState("");
  const [securityPanel,setSecurityPanel]=useState<SecurityPanel>(null);
  const [twoFactor,setTwoFactor]=useState(false);
  const [criticalApproval,setCriticalApproval]=useState(true);
  const [retentionDays,setRetentionDays]=useState("30");
  const [passwords,setPasswords]=useState({current:"",next:"",repeat:""});
  const [participantPasswordBusy,setParticipantPasswordBusy]=useState(false);
  const [participantPasswordError,setParticipantPasswordError]=useState("");
  const [manager,setManager]=useState(currentProfileName());
  const [managerAssistant,setManagerAssistant]=useState("");
  const [adminRoleOpen,setAdminRoleOpen]=useState<AdminRole|null>(null);
  const [selectedAdmin,setSelectedAdmin]=useState("");
  const [selectedGuide,setSelectedGuide]=useState<Guide|null>(null);
  const [deleteGuideConfirm,setDeleteGuideConfirm]=useState(false);
  const [reviewEvent,setReviewEvent]=useState("");
  const [reviewedEvents,setReviewedEvents]=useState<string[]>([]);
  const [completedParticipantRoutes,setCompletedParticipantRoutes]=useState<SavedRoute[]>([]);
  const [participantRoutes,setParticipantRoutes]=useState<SavedRoute[]>([]);
  const [participantRouteQuery,setParticipantRouteQuery]=useState("");
  const [selectedParticipantRoute,setSelectedParticipantRoute]=useState<SavedRoute|null>(null);
  const [dismissedHistoryRouteIds,setDismissedHistoryRouteIds]=useState<number[]>([]);
  const [historyDeleteRoute,setHistoryDeleteRoute]=useState<SavedRoute|null>(null);
  const [archiveDeleteRoute,setArchiveDeleteRoute]=useState<SavedRoute|null>(null);
  const [reviewForm,setReviewForm]=useState({organization:5,guidance:5,safety:5,routeMatch:5,satisfaction:5,comment:""});
  const [reviews,setReviews]=useState<ClubReview[]>([]);
  useEffect(()=>{
    let active=true;
    const normalize=(profile:Record<string,unknown>)=>{const countryCode=String(profile.countryCode||"TR");const rawPhone=String(profile.phoneNational||profile.phone||"");const dialDigits=String(Country.getCountryByCode(countryCode)?.phonecode||"").replace(/\D/g,"");const allDigits=rawPhone.replace(/\D/g,"");const phoneNational=profile.phoneNational?allDigits:(dialDigits&&allDigits.startsWith(dialDigits)?allDigits.slice(dialDigits.length):allDigits.replace(/^0/,""));return {...profile,countryCode,phoneNational,gender:normalizeProfileGender(profile.gender)}};
    let localProfile:Record<string,unknown>={};
    try{const saved=appStorage.getItem("patikayolcusu-participant-profile");if(saved){localProfile=normalize(JSON.parse(saved));setParticipantProfile(current=>({...current,...localProfile}))}}catch{}
    const mergeRemote=(remote:Record<string,unknown>)=>{
      const localGender=normalizeProfileGender(localProfile.gender);
      const remoteGender=normalizeProfileGender(remote.gender);
      const localAt=String(localProfile.genderUpdatedAt||"");
      const remoteAt=String(remote.updatedAt||"");
      const remoteIsNewer=Boolean(remoteAt)&&Boolean(localAt)&&remoteAt>localAt;
      const pendingMismatch=Boolean(localProfile.genderPending)&&Boolean(localGender)&&remoteGender!==localGender;
      const keepLocal=Boolean(localGender)&&(!remoteGender||pendingMismatch||!remoteIsNewer);
      return normalize({...localProfile,...remote,gender:keepLocal?localGender:(remoteGender||localGender),genderPending:keepLocal?Boolean(localProfile.genderPending):false,genderUpdatedAt:keepLocal?localProfile.genderUpdatedAt:(remote.updatedAt||localProfile.genderUpdatedAt)});
    };
    const load=async()=>{
      try{
        const response=await apiFetch("/api/member-profile",{cache:"no-store"});if(!response.ok||!active)return;
        const data=await response.json() as {memberProfile?:Record<string,unknown>|null};
        let pending:Record<string,unknown>|null=null;try{pending=JSON.parse(appStorage.getItem("patikayolcusu-member-profile-update")||"null")}catch{}
        if(typeof pending?.photo==="string"&&pending.photo.startsWith("data:")){
          const retry=await apiFetch("/api/member-profile",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:pending.name||localProfile.name,phone:pending.phone||localProfile.phone,countryCode:pending.countryCode||localProfile.countryCode,email:localProfile.email,identity:pending.identity||localProfile.identity,gender:pending.gender||localProfile.gender||"",photo:pending.photo})});
          if(retry.ok){const result=await retry.json() as {linkedToClub?:boolean;memberProfile?:Record<string,unknown>};if(result.linkedToClub&&result.memberProfile&&active){const persisted=mergeRemote(result.memberProfile);localProfile=persisted;appStorage.setItem("patikayolcusu-participant-profile",JSON.stringify(persisted));appStorage.setItem("patikayolcusu-member-profile-update",JSON.stringify({...pending,photo:result.memberProfile.photo||""}));setParticipantProfile(current=>({...current,...persisted}));window.dispatchEvent(new CustomEvent("patikayolcusu-member-profile-updated",{detail:{profile:persisted}}));return}}
          setParticipantProfile(current=>({...current,...localProfile}));return;
        }
        if(!active||!data.memberProfile)return;
        const persisted=normalize({...mergeRemote(data.memberProfile),photo:data.memberProfile.photo||""});setParticipantProfile(current=>({...current,...persisted}));appStorage.setItem("patikayolcusu-participant-profile",JSON.stringify(persisted));window.dispatchEvent(new CustomEvent("patikayolcusu-member-profile-updated",{detail:{profile:persisted}}));
      }catch{}
    };
    void load();return()=>{active=false}
  },[]);
  useEffect(()=>{const apply=()=>{const savedConsents=readUserPreference("consents");if(savedConsents)setConsents(current=>({...current,...savedConsents}));const savedAlerts=readUserPreference("participantAlerts");if(savedAlerts)setParticipantAlerts(current=>({...current,...savedAlerts}));const dismissed=readUserPreference("dismissedHistoryRoutes");if(Array.isArray(dismissed))setDismissedHistoryRouteIds(dismissed)};apply();window.addEventListener("connecttrail-user-preferences-updated",apply);return()=>window.removeEventListener("connecttrail-user-preferences-updated",apply)},[]);
  const [legacyClubImage,setLegacyClubImage]=useState("");
  useEffect(()=>{setLegacyClubImage(appStorage.getItem("patikayolcusu-club-image")||"");let active=true;const refresh=()=>{const clubId=activeClubId();const query=clubId?`&clubId=${encodeURIComponent(clubId)}`:"";void apiFetch(`/api/club-logo?meta=1${query}`,{headers:clubAuthHeaders(),cache:"no-store"}).then(async response=>response.ok?await response.json() as {url?:string}:null).then(data=>{if(active)setClubImage(typeof data?.url==="string"?data.url:"")}).catch(()=>{if(active)setClubImage("")})};refresh();window.addEventListener("patikayolcusu-club-image-updated",refresh);window.addEventListener("patikayolcusu-club-profile-updated",refresh);return()=>{active=false;window.removeEventListener("patikayolcusu-club-image-updated",refresh);window.removeEventListener("patikayolcusu-club-profile-updated",refresh)}},[]);
  useEffect(()=>{
    const normalizePhone=(profile:ClubProfile)=>{const countries=Country.getAllCountries();const fullDigits=String(profile.phone||"").replace(/\D/g,"");const selectedCode=profile.phoneCountryCode||countries.slice().sort((a,b)=>String(b.phonecode).replace(/\D/g,"").length-String(a.phonecode).replace(/\D/g,"").length).find(country=>String(profile.phone||"").trim().startsWith(`+${String(country.phonecode).replace(/^\+/,"")}`))?.isoCode||"TR";const dialDigits=String(Country.getCountryByCode(selectedCode)?.phonecode||"").replace(/\D/g,"");const phoneNational=String(profile.phoneNational||"").replace(/\D/g,"")||(dialDigits&&fullDigits.startsWith(dialDigits)?fullDigits.slice(dialDigits.length):fullDigits.replace(/^0/,""));return {...profile,phoneCountryCode:selectedCode,phoneNational}};
    const draft=appStorage.getItem(clubProfileDraftKey);
    try{const saved=draft||appStorage.getItem("patikayolcusu-club-profile");if(saved){const profile=normalizePhone(JSON.parse(saved) as ClubProfile);setClubProfile(current=>({...current,...profile,name:profile.name?.trim()||defaultClubName}));if(!draft)savedClubNameRef.current=profile.name?.trim()||defaultClubName}}catch{}
    apiFetch("/api/club-profile").then(response=>response.ok?response.json():null).then((profile:ClubProfile|null)=>{if(!profile?.name)return;savedClubNameRef.current=profile.name.trim();if(appStorage.getItem(clubProfileDraftKey))return;let local={} as ClubProfile;try{local=JSON.parse(appStorage.getItem("patikayolcusu-club-profile")||"{}") as ClubProfile}catch{}const next=normalizePhone(mergeClubProfile(local,{...profile,name:profile.name.trim()}));setClubProfile(current=>({...current,...next}));appStorage.setItem("patikayolcusu-club-profile",JSON.stringify(next));window.dispatchEvent(new Event("patikayolcusu-club-profile-updated"))}).catch(()=>{});
  },[]);
  useEffect(()=>{const load=()=>{try{const events:ManagedEvent[]=JSON.parse(appStorage.getItem("patikayolcusu-events")||"[]");const active=events.filter(event=>event.published&&!event.cancelledAt&&!event.completedAt).sort((a,b)=>a.rawDate.localeCompare(b.rawDate));setSocialEvents(active);setSocialEventId(current=>current&&active.some(event=>event.id===current)?current:active[0]?.id||null)}catch{setSocialEvents([]);setSocialEventId(null)}};load();window.addEventListener("patikayolcusu-events-updated",load);window.addEventListener("storage",load);return()=>{window.removeEventListener("patikayolcusu-events-updated",load);window.removeEventListener("storage",load)}},[]);
  useEffect(()=>{let active=true;const loadGuides=()=>{const saved=appStorage.getItem("patikayolcusu-guides");let local:Guide[]=[];try{local=JSON.parse(saved||"[]")}catch{};setGuides(local.map(guide=>({...(!guide.pending&&guideProfiles[guide.name]?guideProfiles[guide.name]:{}),...guide})));void apiFetch("/api/club-data",{cache:"no-store"}).then(async response=>{if(!response.ok)return;let data=await response.json() as {guides?:Guide[];members?:Guide[];announcements?:Announcement[];invitations?:ClubInvitation[]};if(!active)return;const localAnnouncements:Announcement[]=JSON.parse(appStorage.getItem("patikayolcusu-announcements")||"[]");const publicAnnouncements=localAnnouncements.filter(item=>(item.kind==="broadcast"||item.kind==="announcement")&&!item.recipientName);const localInvitations:ClubInvitation[]=JSON.parse(appStorage.getItem("patikayolcusu-club-invitations")||"[]");const remoteGuides=Array.isArray(data.guides)?data.guides:[];const remoteAnnouncements=Array.isArray(data.announcements)?data.announcements:[];const remoteInvitations=Array.isArray(data.invitations)?data.invitations:[];if(remoteGuides.length===0&&remoteAnnouncements.length===0&&remoteInvitations.length===0&&(local.length||publicAnnouncements.length||localInvitations.length)){const importResponse=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"legacy.import",guides:local,announcements:publicAnnouncements,invitations:localInvitations})});if(importResponse.ok){const refresh=await apiFetch("/api/club-data",{cache:"no-store"});if(refresh.ok)data=await refresh.json() as typeof data}}if(!active)return;const remote=mergeClubGuideProfiles(Array.isArray(data.guides)?data.guides:[],Array.isArray(data.members)?data.members:[]);const profileByPhone=new Map(local.map(guide=>[String(guide.phone||"").replace(/\D/g,""),guide]));const merged=remote.map(guide=>{const legacy=profileByPhone.get(String(guide.phone||"").replace(/\D/g,""));return {...legacy,...guide,identity:guide.profileSynced?guide.identity:(guide.identity||legacy?.identity||""),photo:guide.profileSynced?guide.photo:(guide.photo||legacy?.photo||"")}});setGuides(merged);appStorage.setItem("patikayolcusu-guides",JSON.stringify(merged));if(Array.isArray(data.invitations)){appStorage.setItem("patikayolcusu-club-invitations",JSON.stringify(data.invitations))}}).catch(()=>{})};const syncMemberPhoto=(event:Event)=>{const profile=(event as CustomEvent).detail?.profile;loadGuides();if(profile?.name)setGuides(current=>current.map(guide=>guide.name===profile.name||String(guide.phone||"").replace(/\D/g,"")===String(profile.phone||"").replace(/\D/g,"")?{...guide,name:profile.name,phone:profile.phone,identity:profile.identity,photo:profile.photo||guide.photo}:guide))};loadGuides();const refreshTimer=window.setInterval(loadGuides,30_000);window.addEventListener("focus",loadGuides);window.addEventListener("patikayolcusu-member-profile-updated",syncMemberPhoto);window.addEventListener("storage",loadGuides);return()=>{active=false;window.clearInterval(refreshTimer);window.removeEventListener("focus",loadGuides);window.removeEventListener("patikayolcusu-member-profile-updated",syncMemberPhoto);window.removeEventListener("storage",loadGuides)}},[]);
  useEffect(()=>{if(role!=="club")return;let active=true;const importOldProfileFields=async()=>{let local:Guide[]=[];try{local=JSON.parse(appStorage.getItem("patikayolcusu-guides")||"[]")}catch{};if(!local.some(guide=>Boolean(guide.identity)||String(guide.photo||"").startsWith("data:")))return;try{const response=await apiFetch("/api/club-data",{cache:"no-store"});if(!response.ok)return;const data=await response.json() as {guides?:Guide[]};const remote=Array.isArray(data.guides)?data.guides:[];const byPhone=new Map(remote.map(guide=>[String(guide.phone||"").replace(/\D/g,""),guide]));const needsImport=local.filter(guide=>{const existing=byPhone.get(String(guide.phone||"").replace(/\D/g,""));return existing&&!existing.profileSynced&&((Boolean(guide.identity)&&!existing.identity)||(String(guide.photo||"").startsWith("data:")&&!existing.photo))});if(!needsImport.length)return;const imported=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"legacy.profiles.import",guides:needsImport})});if(!imported.ok||!active)return;const refreshed=await apiFetch("/api/club-data",{cache:"no-store"});if(!refreshed.ok)return;const latest=await refreshed.json() as {guides?:Guide[]};if(!active||!Array.isArray(latest.guides))return;const remoteByPhone=new Map(latest.guides.map(guide=>[String(guide.phone||"").replace(/\D/g,""),guide]));const merged=local.map(guide=>{const server=remoteByPhone.get(String(guide.phone||"").replace(/\D/g,""));return {...guide,...server,identity:server?.profileSynced?server.identity:(server?.identity||guide.identity||""),photo:server?.profileSynced?server.photo:(server?.photo||guide.photo||"")}});setGuides(merged);appStorage.setItem("patikayolcusu-guides",JSON.stringify(merged))}catch{}};void importOldProfileFields();return()=>{active=false}},[role]);
  useEffect(()=>{const load=()=>{try{const saved=JSON.parse(appStorage.getItem("patikayolcusu-club-admin-notifications")||"[]");setMemberUpdates(Array.isArray(saved)?saved.slice(0,20):[])}catch{setMemberUpdates([])}};load();window.addEventListener("patikayolcusu-club-admin-notifications-updated",load);window.addEventListener("storage",load);return()=>{window.removeEventListener("patikayolcusu-club-admin-notifications-updated",load);window.removeEventListener("storage",load)}},[]);
  useEffect(()=>{const load=()=>{try{const saved=JSON.parse(appStorage.getItem(clubNotificationPreferencesKey())||"{}");setClubNotificationPreferences(current=>({...current,...saved}))}catch{setClubNotificationPreferences({eventApplication:true,attendanceChange:true,safetyAlerts:true,routeSummary:true})}};load();window.addEventListener("storage",load);return()=>window.removeEventListener("storage",load)},[role]);
  useEffect(()=>{if(role!=="club")return;let active=true;const apply=(settings:Record<string,unknown>)=>{if(!active)return;setTwoFactor(Boolean(settings.twoFactor));setCriticalApproval(settings.criticalApproval!==false);setRetentionDays(String(settings.retentionDays||"30"));setManager(String(settings.manager||currentProfileName()));setManagerAssistant(String(settings.managerAssistant||""))};let local:Record<string,unknown>={};try{local=JSON.parse(appStorage.getItem("patikayolcusu-security")||"{}")}catch{}apply(local);void apiFetch("/api/club-settings",{cache:"no-store"}).then(async response=>{if(!response.ok)return;const data=await response.json() as {settings?:Record<string,unknown>};if(!data.settings)return;const merged={...local,...data.settings};try{appStorage.setItem("patikayolcusu-security",JSON.stringify(merged))}catch{}apply(merged)}).catch(()=>{});return()=>{active=false}},[role]);
  useEffect(()=>{let active=true;const merge=(local:ClubReview[],remote:ClubReview[])=>{const map=new Map<string,ClubReview>();[...remote,...local].forEach(item=>{if(item&&typeof item.event==="string")map.set(String(item.id??`${item.event}:${item.createdAt}`),item)});return[...map.values()]};const load=async()=>{let local:ClubReview[]=[];try{const saved=appStorage.getItem("patikayolcusu-club-reviews");if(saved)local=JSON.parse(saved)}catch{}if(active&&local.length)setReviews(local);try{const response=await apiFetch("/api/club-data",{cache:"no-store"});if(!response.ok)return;const data=await response.json() as {reviews?:ClubReview[];myReviewedEvents?:string[]};if(!active)return;const {migrated,cleanedLocal}=await migrateLocalClubReviews(local,Array.isArray(data.myReviewedEvents)?data.myReviewedEvents:[]);if(!active)return;const serverEventSet=new Set(Array.isArray(data.myReviewedEvents)?data.myReviewedEvents:[]);const pendingLocal=cleanedLocal.filter(item=>item&&typeof item.event==="string"&&appStorage.getItem(`patikayolcusu-reviewed:${item.event}`)==="1"&&!serverEventSet.has(item.event));if(Array.isArray(data.reviews)||migrated.length){const merged=merge([...migrated,...pendingLocal],data.reviews||[]);setReviews(merged);try{appStorage.setItem("patikayolcusu-club-reviews",JSON.stringify(merged))}catch{}}if(Array.isArray(data.myReviewedEvents)||migrated.length)setReviewedEvents(current=>[...new Set([...current,...[...(data.myReviewedEvents||[]),...migrated.map(item=>item.event)].filter(Boolean)])])}catch{}};const refresh=()=>{void load()};void load();window.addEventListener("patikayolcusu-reviews-updated",refresh);window.addEventListener("focus",refresh);return()=>{active=false;window.removeEventListener("patikayolcusu-reviews-updated",refresh);window.removeEventListener("focus",refresh)}},[]);
  useEffect(()=>{setReviewedEvents(["Ballıkayalar Kanyonu","Polonezköy Orman Rotası","Belgrad Ormanı Parkuru"].filter(name=>appStorage.getItem(`patikayolcusu-reviewed:${name}`)))},[]);
  useEffect(()=>{const loadParticipantRoutes=()=>{try{const archived=JSON.parse(appStorage.getItem("patikayolcusu-participant-routes")||"[]") as SavedRoute[];const planned=JSON.parse(appStorage.getItem(personalRouteStorageKey)||"[]") as PersonalRoutePlan[];const converted=(Array.isArray(planned)?planned:[]).filter(route=>route.status!=="draft").map(route=>{const elevation=personalRouteElevation(route.points||[]);return{id:route.id,routeKey:route.routeKey||("planner:"+route.id),name:route.name,completedAt:route.updatedAt||route.createdAt,distanceKm:route.distanceKm,durationSeconds:Math.max(60,route.durationMinutes*60),movingDurationSeconds:Math.max(60,route.durationMinutes*60),elevationGainM:elevation?.gain||0,minElevationM:elevation?.min||0,maxElevationM:elevation?.max||0,averageSpeedKmh:route.averageSpeedKmh||0,maxSpeedKmh:route.averageSpeedKmh||0,routeType:route.routeType,activity:route.activity||"walk",guideName:participantProfile.name,points:(route.points||[]).map(point=>[point.lon,point.lat] as [number,number]),elevationProfile:(route.points||[]).map(point=>point.ele).filter((value):value is number=>typeof value==="number")} satisfies SavedRoute});const plannedById=new Map((Array.isArray(planned)?planned:[]).map(route=>[route.id,route]));const archivedWithActivity=(Array.isArray(archived)?archived:[]).map(route=>({...route,activity:route.activity||plannedById.get(route.id)?.activity||"walk"}));const merged=[...archivedWithActivity,...converted].filter((route,index,all)=>all.findIndex(item=>item.id===route.id)===index).sort((a,b)=>new Date(b.completedAt).getTime()-new Date(a.completedAt).getTime());setParticipantRoutes(merged.filter(route=>!String(route.routeKey||"").startsWith("walk-report:")))}catch{setParticipantRoutes([])}};loadParticipantRoutes();let active=true;void syncLegacyRouteArchive(participantProfile.name||"Katılımcı").then(routes=>{if(!active)return;const merged=routes.filter(route=>route.status!=="deleted").map(route=>{const id=route.routeKey?.startsWith("walk-report:")?Number(route.routeKey.slice("walk-report:".length)):route.id;return{...route,id:Number.isFinite(id)?id:route.id} as SavedRoute}).sort((a,b)=>new Date(b.completedAt).getTime()-new Date(a.completedAt).getTime());setParticipantRoutes(merged.filter(route=>!String(route.routeKey||"").startsWith("walk-report:")))}).catch(()=>{});window.addEventListener("connecttrail-personal-routes-updated",loadParticipantRoutes);window.addEventListener("storage",loadParticipantRoutes);return()=>{active=false;window.removeEventListener("connecttrail-personal-routes-updated",loadParticipantRoutes);window.removeEventListener("storage",loadParticipantRoutes)}},[participantProfile.name]);
  useEffect(()=>{const loadCompletedWalks=()=>{try{const reports:WalkReportData[]=JSON.parse(appStorage.getItem("patikayolcusu-walk-reports")||"[]");const routes=reports.filter(report=>report&&Number.isFinite(report.id)&&report.name&&report.completedAt&&(!report.eligibleParticipants?.length||report.eligibleParticipants.includes(participantProfile.name))).map(report=>({...report} as SavedRoute));setCompletedParticipantRoutes(routes);setReviewedEvents(current=>[...new Set([...current,...routes.filter(route=>appStorage.getItem(`patikayolcusu-reviewed:${route.name}`)).map(route=>route.name)])])}catch{setCompletedParticipantRoutes([])}void syncLegacyRouteArchive(participantProfile.name||"Katılımcı").then(archive=>{const remote=archive.filter(route=>route.status!=="deleted"&&(route.status==="completed"||route.routeKey?.startsWith("walk-report:"))).map(route=>{const metadata=route.metadata||{};const routeId=route.routeKey?.startsWith("walk-report:")?Number(route.routeKey.slice("walk-report:".length)):route.id;return{...route,id:Number.isFinite(routeId)?routeId:route.id,clubName:String(metadata.clubName||route.clubName||""),sweepName:String(metadata.sweepName||route.sweepName||""),participantName:String(metadata.participantName||route.participantName||participantProfile.name||"Katılımcı"),participantPhoto:String(metadata.participantPhoto||route.participantPhoto||""),eligibleParticipants:Array.isArray(metadata.eligibleParticipants)?metadata.eligibleParticipants as string[]:route.eligibleParticipants||[],sharedReport:Boolean(route.sharedReport),canDelete:route.canDelete!==false} as WalkReportData}).filter(route=>route.sharedReport||!route.eligibleParticipants?.length||route.eligibleParticipants.includes(participantProfile.name));setCompletedParticipantRoutes(remote);setReviewedEvents(current=>[...new Set([...current,...remote.filter(route=>appStorage.getItem(`patikayolcusu-reviewed:${route.name}`)).map(route=>route.name)])])}).catch(()=>{})};loadCompletedWalks();window.addEventListener("patikayolcusu-walk-reports-updated",loadCompletedWalks);window.addEventListener("patikayolcusu-member-profile-updated",loadCompletedWalks);window.addEventListener("storage",loadCompletedWalks);return()=>{window.removeEventListener("patikayolcusu-walk-reports-updated",loadCompletedWalks);window.removeEventListener("patikayolcusu-member-profile-updated",loadCompletedWalks);window.removeEventListener("storage",loadCompletedWalks)}},[participantProfile.name]);
  const saveSecurity=async(next:Record<string,unknown>)=>{const value={twoFactor,criticalApproval,retentionDays,manager,managerAssistant,...next};try{appStorage.setItem("patikayolcusu-security",JSON.stringify(value))}catch{/* Yerel önbellek yazılamadı. */}try{const response=await apiFetch("/api/club-settings",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({settings:value})});if(!response.ok)throw new Error();notify("Güvenlik ayarı kaydedildi")}catch{notify("Güvenlik ayarı kaydedilemedi · Bağlantıyı kontrol edin")}};
  const assignAdmin=()=>{if(!adminRoleOpen||!selectedAdmin)return;if(adminRoleOpen==="manager"&&selectedAdmin===managerAssistant){notify("Yönetici ve yönetici yardımcısı farklı kişiler olmalı");return}if(adminRoleOpen==="assistant"&&selectedAdmin===manager){notify("Yönetici ve yönetici yardımcısı farklı kişiler olmalı");return}if(adminRoleOpen==="manager"){setManager(selectedAdmin);saveSecurity({manager:selectedAdmin})}else{setManagerAssistant(selectedAdmin);saveSecurity({managerAssistant:selectedAdmin})}setAdminRoleOpen(null);notify(adminRoleOpen==="manager"?"Kulüp yöneticisi güncellendi":"Yönetici yardımcısı güncellendi")};
  const changePassword=async()=>{if(passwords.next.length<8){notify("Yeni şifre en az 8 karakter olmalı");return}if(passwords.next!==passwords.repeat){notify("Yeni şifreler birbiriyle eşleşmiyor");return}try{await onChangePassword(passwords.next);setPasswords({current:"",next:"",repeat:""});setSecurityPanel(null);notify("Şifre başarıyla değiştirildi")}catch(error){notify(error instanceof Error?error.message:"Şifre değiştirilemedi")}};
  const changeParticipantPassword=async(event:React.FormEvent)=>{event.preventDefault();setParticipantPasswordError("");if(passwords.next.length<8){setParticipantPasswordError("Yeni şifre en az 8 karakter olmalı.");return}if(passwords.next!==passwords.repeat){setParticipantPasswordError("Yeni şifreler birbiriyle eşleşmiyor.");return}setParticipantPasswordBusy(true);try{await onChangePassword(passwords.next);setPasswords({current:"",next:"",repeat:""})}catch(error){setParticipantPasswordError(error instanceof Error?error.message:"Şifre değiştirilemedi.")}finally{setParticipantPasswordBusy(false)}};
  const saveClubImage=async(value:string)=>{const response=await apiFetch("/api/club-logo",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify({image:value})});const result=await response.json() as {url?:string;error?:string};if(!response.ok||!result.url)throw new Error(result.error||"Kulüp logosu sunucuya kaydedilemedi.");setClubImage(result.url);setLegacyClubImage("");appStorage.removeItem("patikayolcusu-club-image");window.dispatchEvent(new Event("patikayolcusu-club-image-updated"));notify("Kulüp logosu tüm cihazlarla eşitlendi")};
  const chooseImage=(file?:File)=>{if(!file)return;if(file.size>5*1024*1024){notify("Görsel en fazla 5 MB olabilir");return}const reader=new FileReader();reader.onerror=()=>notify("Görsel okunamadı, lütfen tekrar deneyin");reader.onload=()=>{void saveClubImage(String(reader.result||"")).catch(error=>notify(error instanceof Error?error.message:"Kulüp logosu kaydedilemedi"))};reader.readAsDataURL(file)};
  const uploadLegacyClubImage=()=>{if(!legacyClubImage)return;void saveClubImage(legacyClubImage).catch(error=>notify(error instanceof Error?error.message:"Eski logo eşitlenemedi"))};
  const removeImage=()=>{void apiFetch("/api/club-logo",{method:"DELETE",headers:clubAuthHeaders()}).then(async response=>{const data=await response.json() as {error?:string};if(!response.ok)throw new Error(data.error||"Kulüp logosu kaldırılamadı.");setClubImage("");setLegacyClubImage("");appStorage.removeItem("patikayolcusu-club-image");window.dispatchEvent(new Event("patikayolcusu-club-image-updated"));notify("Kulüp logosu tüm cihazlardan kaldırıldı")}).catch(error=>notify(error instanceof Error?error.message:"Kulüp logosu kaldırılamadı"))};
  const clubLocale=language==="en"?"en":"tr";
  const clubRegionNames=new Intl.DisplayNames([clubLocale],{type:"region"});
  const clubCountries=Country.getAllCountries().map(item=>({...item,label:clubRegionNames.of(item.isoCode)||item.name})).sort((a,b)=>a.label.localeCompare(b.label,clubLocale));
  const participantCountry=clubCountries.find(item=>item.isoCode===participantProfile.countryCode)||clubCountries.find(item=>item.isoCode==="TR")||clubCountries[0];
  const participantDialCode=`+${String(participantCountry?.phonecode||"").replace(/^\+/,"")}`;
  const participantIdentityLabel=participantProfile.countryCode==="TR"?"T.C. Kimlik Numarası":"Kimlik / Pasaport Numarası";
  const participantIdentityMaxLength=participantProfile.countryCode==="TR"?11:24;
  const clubPhoneCountry=clubCountries.find(item=>item.isoCode===(clubProfile.phoneCountryCode||"TR"))||clubCountries.find(item=>item.isoCode==="TR")||clubCountries[0];
  const clubPhoneDialCode=`+${String(clubPhoneCountry?.phonecode||"").replace(/^\+/,"")}`;
  const newUserCountry=clubCountries.find(item=>item.isoCode===newUserCountryCode)||clubCountries.find(item=>item.isoCode==="TR")||clubCountries[0];
  const newUserDialCode=`+${String(newUserCountry?.phonecode||"").replace(/^\+/,"")}`;
  const geoKey=(value:string)=>value.trim().toLocaleLowerCase("tr").replaceAll("ı","i").normalize("NFD").replace(/[\u0300-\u036f]/g,"");
  const clubCountryCode=clubCountries.find(item=>[item.name,new Intl.DisplayNames(["tr"],{type:"region"}).of(item.isoCode)||"",new Intl.DisplayNames(["en"],{type:"region"}).of(item.isoCode)||""].some(name=>geoKey(name)===geoKey(clubProfile.country)))?.isoCode||"";
  const clubStates=clubCountryCode?State.getStatesOfCountry(clubCountryCode).sort((a,b)=>a.name.localeCompare(b.name,clubLocale)):[];
  const clubStateCode=clubStates.find(item=>geoKey(item.name)===geoKey(clubProfile.province))?.isoCode||"";
  const clubDistricts=clubCountryCode&&clubStateCode?City.getCitiesOfState(clubCountryCode,clubStateCode).sort((a,b)=>a.name.localeCompare(b.name,clubLocale)):[];
  const editClubProfile=(patch:Partial<ClubProfile>)=>{const next={...clubProfile,...patch};setClubProfile(next);try{appStorage.setItem(clubProfileDraftKey,JSON.stringify(next))}catch{}};
  const updateClubName=(name:string)=>editClubProfile({name});
  const saveClubProfile=async()=>{
    setClubProfileSaveError("");
    const phoneNational=String(clubProfile.phoneNational||"").replace(/\D/g,"");
    const dialDigits=clubPhoneDialCode.replace(/\D/g,"");
    const clean={...clubProfile,name:clubProfile.name.trim(),managerName:(clubProfile.managerName||"").trim(),description:clubProfile.description.trim(),phoneCountryCode:clubPhoneCountry.isoCode,phoneNational,phone:phoneNational?`${clubPhoneDialCode} ${phoneNational}`:"",email:clubProfile.email.trim(),country:clubProfile.country.trim(),province:clubProfile.province.trim(),district:clubProfile.district.trim(),instagram:(clubProfile.instagram||"").trim(),facebook:(clubProfile.facebook||"").trim()};
    if(!clean.name){notify("Kulüp adı boş bırakılamaz");return}
    if(phoneNational&&(phoneNational.length<4||`${dialDigits}${phoneNational}`.length>15)){notify("Kulüp telefon numarasını ülke koduyla birlikte geçerli biçimde girin");return}
    try{appStorage.setItem(clubProfileDraftKey,JSON.stringify(clean))}catch{}
    try{
      const response=await apiFetch("/api/club-profile",{method:"POST",headers:clubAuthHeaders(),body:JSON.stringify(clean)});
      await readClubProfileSaveResponse(response,clean);
      const confirmed=await readClubProfileSaveResponse(await apiFetch("/api/club-profile",{cache:"no-store"}),clean);
      const persisted={...clean,updatedAt:typeof confirmed.updatedAt==="string"?confirmed.updatedAt:clean.updatedAt};
      syncStoredClubName(savedClubNameRef.current,clean.name);
      appStorage.removeItem("connecttrail-club-name");
      appStorage.setItem("patikayolcusu-club-profile",JSON.stringify(persisted));
      appStorage.removeItem(clubProfileDraftKey);
      savedClubNameRef.current=clean.name;
      setClubProfile(persisted);
      window.dispatchEvent(new Event("patikayolcusu-club-profile-updated"));
      window.dispatchEvent(new Event("patikayolcusu-announcements-updated"));
      window.dispatchEvent(new Event("patikayolcusu-invitations-updated"));
      window.dispatchEvent(new Event("patikayolcusu-events-updated"));
      notify("Kulüp bilgileri kaydedildi");
    }catch(error){const message=error instanceof Error?error.message:"Kulüp bilgileri kaydedilemedi · Tekrar deneyin";setClubProfileSaveError(`${message} Girdiğiniz bilgiler bu cihazda taslak olarak korunuyor.`);notify("Kulüp bilgileri kaydedilemedi · Ayrıntı aşağıda")}
  };
  const selectedSocialEvent=socialEvents.find(event=>event.id===socialEventId)||null;
  const selectedSocialEventRef=useRef(selectedSocialEvent);
  selectedSocialEventRef.current=selectedSocialEvent;
  const socialEventDate=(event:ManagedEvent)=>event.rawDate?new Intl.DateTimeFormat(language==="en"?"en-US":"tr-TR",{dateStyle:"long"}).format(new Date(`${event.rawDate}T12:00:00`)):event.date;
  const socialEventName=(name:string)=>language==="en"?name.replace(/ Kanyonu?/g," Canyon").replace(/ Yürüyüşü?$/," Hike").replace(/ Orman Parkuru$/," Forest Route"):name;
  useEffect(()=>{const selectedSocialEvent=selectedSocialEventRef.current;const photos=selectedSocialEvent?.photos||[];const defaults=[photos.find(photo=>photo.id===selectedSocialEvent?.coverPhotoId),...photos].filter((photo,index,array)=>photo&&array.findIndex(item=>item?.id===photo.id)===index).slice(0,2) as EventPhoto[];setSelectedPosterPhotoIds(defaults.map(photo=>photo.id));setSocialPoster("")},[socialEventId]);
  const togglePosterPhoto=(id:string)=>{setSocialPoster("");setSelectedPosterPhotoIds(current=>current.includes(id)?current.filter(photoId=>photoId!==id):current.length<2?[...current,id]:(notify("Afiş için en fazla 2 fotoğraf seçebilirsiniz"),current))};
  const makeSocialPoster=async()=>{
    if(!selectedSocialEvent){notify("Afiş oluşturmak için yayında bir etkinlik bulunmuyor");return}
    setPosterBusy(true);
    try{
      const photos=selectedSocialEvent.photos||[];
      const photoUrls=selectedPosterPhotoIds.map(id=>photos.find(photo=>photo.id===id)?.url).filter((url):url is string=>Boolean(url)).slice(0,2);
      const poster=await createSocialPoster({
        format:socialFormat,
        language,
        event:selectedSocialEvent,
        club:{name:clubProfile.name.trim()||linkedClubName,description:clubProfile.description,province:clubProfile.province,district:clubProfile.district},
        photoUrls,
        logoUrl:clubImage||legacyClubImage||undefined,
      });
      setSocialPoster(poster);
      notify("Sosyal medya afişi hazırlandı");
    }catch{notify("Afiş hazırlanamadı · Lütfen yeniden deneyin")}finally{setPosterBusy(false)}
  };
  const downloadSocialPoster=()=>{if(!socialPoster||!selectedSocialEvent)return;const link=document.createElement("a");link.href=socialPoster;link.download=`${selectedSocialEvent.name.replace(/[^a-z0-9ğüşöçıİĞÜŞÖÇ]+/gi,"-")}-${socialFormat}.jpg`;link.click()};
  const shareSocialPoster=async()=>{if(!socialPoster||!selectedSocialEvent)return;const blob=await (await apiFetch(socialPoster)).blob();const file=new File([blob],"connecttrail-etkinlik.jpg",{type:"image/jpeg"});if(navigator.share&&navigator.canShare?.({files:[file]})){await navigator.share({title:selectedSocialEvent.name,text:`${linkedClubName} · ${selectedSocialEvent.date}`,files:[file]})}else{downloadSocialPoster();notify("Görsel indirildi · Instagram veya Facebook'ta paylaşabilirsiniz")}};
  const addUser=async()=>{const name=newUserName.trim();const email=newUserEmail.trim().toLowerCase();const nationalNumber=newUserPhone.replace(/\D/g,"");const dialDigits=newUserDialCode.replace(/\D/g,"");const phone=nationalNumber?`${newUserDialCode} ${nationalNumber}`:"";if(!name||!nationalNumber||!email){notify("Ad soyad, e-posta ve telefon numarasını doldurun");return}if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){notify("Geçerli bir e-posta adresi girin");return}if(nationalNumber.length<4||`${dialDigits}${nationalNumber}`.length>15){notify("Telefon numarasını ülke koduyla birlikte geçerli biçimde girin");return}if(guides.some(guide=>guide.phone.replace(/\D/g,"")===`${dialDigits}${nationalNumber}`||guide.email?.trim().toLowerCase()===email)){notify("Bu telefon veya e-posta rehber listesinde zaten kayıtlı");return}try{const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"guide.add",name,email,phone,clubName:clubProfile.name})});const result=await response.json() as {guide?:Guide;invitation?:ClubInvitation;error?:string};if(!response.ok||!result.guide||!result.invitation)throw new Error(result.error||"Kullanıcı sunucuya kaydedilemedi");const next=[result.guide,...guides.filter(item=>item.phone.replace(/\D/g,"")!==`${dialDigits}${nationalNumber}`)];setGuides(next);appStorage.setItem("patikayolcusu-guides",JSON.stringify(next));const invitations:ClubInvitation[]=JSON.parse(appStorage.getItem("patikayolcusu-club-invitations")||"[]");appStorage.setItem("patikayolcusu-club-invitations",JSON.stringify([result.invitation,...invitations]));window.dispatchEvent(new Event("patikayolcusu-invitations-updated"));setNewUserName("");setNewUserEmail("");setNewUserCountryCode("TR");setNewUserPhone("");setAddUserOpen(false);notify("Rehber daveti kaydedildi · Kullanıcı bu e-posta ile hesap açınca daveti görecek")}catch(error){notify(error instanceof Error?error.message:"Kullanıcı kaydedilemedi · Bağlantıyı kontrol edin")}};
  const resendInvitation=async(guide:Guide)=>{try{const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"guide.resend",name:guide.name,email:guide.email,phone:guide.phone,clubName:clubProfile.name})});const result=await response.json() as {guide?:Guide;invitation?:ClubInvitation;error?:string};if(!response.ok||!result.guide||!result.invitation)throw new Error(result.error||"Davet sunucuya kaydedilemedi");const nextGuides=guides.map(item=>item.phone===guide.phone?result.guide!:item);setGuides(nextGuides);appStorage.setItem("patikayolcusu-guides",JSON.stringify(nextGuides));const invitations:ClubInvitation[]=JSON.parse(appStorage.getItem("patikayolcusu-club-invitations")||"[]");appStorage.setItem("patikayolcusu-club-invitations",JSON.stringify([result.invitation,...invitations]));setSelectedGuide(result.guide);window.dispatchEvent(new Event("patikayolcusu-invitations-updated"));notify(guide.email?"Davet yenilendi · Bu e-posta ile giriş yapınca hesapta görünür":"Davet yenilendi · Telefon doğrulamasıyla kabul edilebilir")}catch(error){notify(error instanceof Error?error.message:"Davet kaydedilemedi · Bağlantıyı kontrol edin")}};
  const currentUserName=currentProfileName();
  const isCurrentUserManager=currentUserName===manager;
  const requestGuideDelete=()=>{if(!selectedGuide)return;if(!isCurrentUserManager){notify("Kişi silme işlemini yalnızca kulüp yöneticisi yapabilir");return}if(selectedGuide.name===manager||selectedGuide.name===managerAssistant){notify("Bu kişiyi silmeden önce yönetici görevini başka bir rehbere devredin");return}setDeleteGuideConfirm(true)};
  const deleteGuide=async()=>{if(!selectedGuide)return;const deletedName=selectedGuide.name;try{const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"guide.delete",phone:selectedGuide.phone})});const result=await response.json() as {error?:string};if(!response.ok)throw new Error(result.error||"Kullanıcı sunucudan silinemedi");const next=guides.filter(guide=>!(guide.name===selectedGuide.name&&guide.phone===selectedGuide.phone));setGuides(next);appStorage.setItem("patikayolcusu-guides",JSON.stringify(next));setDeleteGuideConfirm(false);setSelectedGuide(null);notify(`${deletedName} kullanıcı listesinden silindi`)}catch(error){notify(error instanceof Error?error.message:"Kullanıcı silinemedi · Bağlantıyı kontrol edin")}};
  const submitReview=async()=>{const key=`patikayolcusu-reviewed:${reviewEvent}`;if(appStorage.getItem(key)){notify("Bu yürüyüşü daha önce değerlendirdiniz");setReviewEvent("");return}const event=reviewEvent.trim();if(!event)return;try{const response=await apiFetch("/api/club-data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"review.create",event,...reviewForm})});const data=await response.json().catch(()=>({})) as {review?:ClubReview;error?:string};if(!response.ok||!data.review)throw new Error(data.error||"Değerlendirme kaydedilemedi. Lütfen tekrar deneyin.");const review=data.review;const saved=JSON.parse(appStorage.getItem("patikayolcusu-club-reviews")||"[]") as ClubReview[];appStorage.setItem("patikayolcusu-club-reviews",JSON.stringify([review,...saved.filter(item=>item.id!==review.id&&item.event!==review.event)]));appStorage.setItem(key,"1");window.dispatchEvent(new Event("patikayolcusu-reviews-updated"));setReviews(current=>[review,...current.filter(item=>item.id!==review.id&&item.event!==review.event)]);setReviewedEvents(current=>[...new Set([...current,event])]);setReviewEvent("");setReviewForm({organization:5,guidance:5,safety:5,routeMatch:5,satisfaction:5,comment:""});notify("Anonim değerlendirmeniz etkinlik arşivine kaydedildi")}catch(error){notify(error instanceof Error?error.message:"Değerlendirme kaydedilemedi. Lütfen tekrar deneyin.")}};
  const seededParticipantHistoryRoutes:SavedRoute[]=[];
  const participantHistoryRoutes=[...completedParticipantRoutes,...seededParticipantHistoryRoutes.filter(seed=>!completedParticipantRoutes.some(route=>route.id===seed.id))].sort((a,b)=>new Date(b.completedAt).getTime()-new Date(a.completedAt).getTime());
  const filteredParticipantRoutes=participantRoutes.filter(route=>route.name.toLocaleLowerCase(language==="en"?"en-US":"tr-TR").includes(participantRouteQuery.trim().toLocaleLowerCase(language==="en"?"en-US":"tr-TR")));
  const pendingHistoryRoutes=participantHistoryRoutes.filter(route=>!participantRoutes.some(item=>item.id===route.id&&(!item.routeKey||item.routeKey.startsWith("participant-route:")))&&(route.sharedReport||!dismissedHistoryRouteIds.includes(route.id)));
  const removeHistoryRoute=()=>{if(!historyDeleteRoute)return;const next=[...new Set([...dismissedHistoryRouteIds,historyDeleteRoute.id])];setDismissedHistoryRouteIds(next);void persistUserPreference("dismissedHistoryRoutes",next);setHistoryDeleteRoute(null);notify(language==="en"?"Removed from hike history":"Yürüyüş geçmişinden kaldırıldı")};
  const removeArchivedRoute=async()=>{if(!archiveDeleteRoute)return;const route=archiveDeleteRoute;const routeId=route.id;try{const params=route.routeKey?"routeKey="+encodeURIComponent(route.routeKey):"id="+routeId;const response=await apiFetch("/api/routes?"+params,{method:"DELETE"});if(!response.ok)throw new Error();const archived=JSON.parse(appStorage.getItem("patikayolcusu-participant-routes")||"[]") as SavedRoute[];const planned=JSON.parse(appStorage.getItem(personalRouteStorageKey)||"[]") as PersonalRoutePlan[];appStorage.setItem("patikayolcusu-participant-routes",JSON.stringify(archived.filter(item=>item.id!==routeId)));if(route.routeKey?.startsWith("walk-report:")){const reportId=Number(route.routeKey.slice("walk-report:".length));const reports=JSON.parse(appStorage.getItem("patikayolcusu-walk-reports")||"[]") as WalkReportData[];appStorage.setItem("patikayolcusu-walk-reports",JSON.stringify(reports.filter(item=>item.id!==reportId)));setCompletedParticipantRoutes(current=>current.filter(item=>item.id!==reportId));}appStorage.setItem(personalRouteStorageKey,JSON.stringify(planned.filter(item=>item.routeKey?item.routeKey!==route.routeKey:item.id!==routeId)));setParticipantRoutes(current=>current.filter(item=>item.routeKey?item.routeKey!==route.routeKey:item.id!==routeId));setSelectedParticipantRoute(current=>current?.routeKey===route.routeKey||current?.id===routeId?null:current);setArchiveDeleteRoute(null);window.dispatchEvent(new Event("connecttrail-personal-routes-updated"));notify(language==="en"?"Route deleted from archive":"Rota arşivden silindi")}catch{notify(language==="en"?"Route could not be deleted. Check your connection and try again.":"Rota silinemedi. İnternet bağlantısını kontrol edip yeniden deneyin.")}};
  const saveParticipantRouteGpx=async(route:SavedRoute)=>{const mapPoints=savedRouteMapPoints(route);if(mapPoints.length<2){notify("Bu rotanın kaydedilebilir harita koordinatları bulunmuyor");return}const escape=(value:string)=>value.replace(/[<>&"']/g,char=>({"<":"&lt;",">":"&gt;","&":"&amp;",'"':"&quot;","'":"&apos;"}[char]||char));const track=mapPoints.map((point,index)=>`<trkpt lat="${point.lat}" lon="${point.lon}">${typeof route.elevationProfile?.[index]==="number"?`<ele>${route.elevationProfile[index]}</ele>`:""}</trkpt>`).join("");const gpx=`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="ConnectTrail" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${escape(route.name)}</name></metadata><trk><name>${escape(route.name)}</name><trkseg>${track}</trkseg></trk></gpx>`;const file=new File([gpx],`${route.name.trim().replace(/[\\/:*?"<>|]+/g,"-")||"ConnectTrail-rota"}.gpx`,{type:"application/gpx+xml"});if(navigator.share&&(!navigator.canShare||navigator.canShare({files:[file]}))){try{await navigator.share({title:route.name,text:`ConnectTrail · ${route.name}`,files:[file]});return}catch(error){if((error as Error).name==="AbortError")return}}const url=URL.createObjectURL(file);const link=document.createElement("a");link.href=url;link.download=file.name;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);notify("Rota GPX olarak kaydedildi")};
  const chooseParticipantPhoto=(file?:File)=>{if(!file)return;if(file.size>5*1024*1024){notify("Fotoğraf en fazla 5 MB olabilir");return}if(!file.type.startsWith("image/")){notify("Lütfen bir fotoğraf seçin");return}const reader=new FileReader();reader.onerror=()=>notify("Fotoğraf okunamadı, lütfen yeniden deneyin");reader.onload=()=>{const image=new Image();image.onerror=()=>notify("Fotoğraf açılamadı, başka bir fotoğraf deneyin");image.onload=()=>{const maxSide=720;const scale=Math.min(1,maxSide/Math.max(image.width,image.height));const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));canvas.getContext("2d")?.drawImage(image,0,0,canvas.width,canvas.height);setParticipantProfile(current=>({...current,photo:canvas.toDataURL("image/jpeg",.82)}));notify("Fotoğraf hazır · Kaydet düğmesine dokunun")};image.src=String(reader.result||"")};reader.readAsDataURL(file)};
  const changeParticipantGender=(value:string)=>{const gender=normalizeProfileGender(value);const pending=Boolean(gender);const now=new Date().toISOString();setParticipantProfile(current=>({...current,gender,genderPending:pending}));try{const saved=JSON.parse(appStorage.getItem("patikayolcusu-participant-profile")||"{}") as Record<string,unknown>;const next={...saved,gender,genderPending:pending,genderUpdatedAt:now};appStorage.setItem("patikayolcusu-participant-profile",JSON.stringify(next));window.dispatchEvent(new CustomEvent("patikayolcusu-member-profile-updated",{detail:{profile:next}}));}catch{}};
  const saveParticipantProfile=async(event?:React.FormEvent)=>{event?.preventDefault();const phoneNational=participantProfile.phoneNational.replace(/\D/g,"");const dialDigits=participantDialCode.replace(/\D/g,"");const identity=participantProfile.identity.trim();if(!participantProfile.name.trim()||!phoneNational){notify("Ad soyad ve telefon numarası boş bırakılamaz");return}if(phoneNational.length<4||`${dialDigits}${phoneNational}`.length>15){notify("Telefon numarasını ülke koduyla birlikte geçerli biçimde girin");return}if(participantProfile.countryCode==="TR"&&identity&&!/^\d{11}$/.test(identity)){notify("Türkiye için T.C. kimlik numarası 11 rakam olmalıdır");return}const clean={...participantProfile,name:participantProfile.name.trim(),countryCode:participantProfile.countryCode,phone:`${participantDialCode} ${phoneNational}`,phoneNational,identity,email:participantProfile.email.trim(),gender:normalizeProfileGender(participantProfile.gender)};const clubs=[clubProfile.name].filter(Boolean);const update={id:Date.now(),memberId:clean.email||clean.name,name:clean.name,phone:clean.phone,identity:clean.identity,countryCode:clean.countryCode,gender:clean.gender,photo:clean.photo,photoUpdated:Boolean(clean.photo),clubs,updatedAt:new Date().toISOString()};let persisted=clean;let syncError="";let linkedToClub=false;try{const response=await apiFetch("/api/member-profile",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:clean.name,phone:clean.phone,countryCode:clean.countryCode,email:clean.email,identity:clean.identity,gender:clean.gender,photo:clean.photo})});const result=await response.json() as {memberProfile?:{photo?:string;gender?:unknown;updatedAt?:string};linkedToClub?:boolean;error?:string};if(!response.ok||!result.memberProfile)throw new Error(result.error||"Profil sunucuya kaydedilemedi");const serverGender=normalizeProfileGender(result.memberProfile.gender);persisted={...clean,gender:serverGender||clean.gender,genderPending:serverGender?false:clean.genderPending,updatedAt:result.memberProfile.updatedAt||clean.updatedAt,genderUpdatedAt:result.memberProfile.updatedAt||clean.genderUpdatedAt,photo:typeof result.memberProfile.photo==="string"?result.memberProfile.photo:clean.photo};linkedToClub=Boolean(result.linkedToClub)}catch(error){syncError=error instanceof Error?error.message:"Sunucuya eşitlenemedi";persisted={...persisted,genderPending:Boolean(persisted.gender)}};try{appStorage.setItem("patikayolcusu-participant-profile",JSON.stringify(persisted));appStorage.setItem("patikayolcusu-member-profile-update",JSON.stringify({...update,photo:persisted.photo}));const parsedGuides:Guide[]=JSON.parse(appStorage.getItem("patikayolcusu-guides")||"[]");const savedGuides:Guide[]=parsedGuides.length?parsedGuides:guides;const cleanPhone=clean.phone.replace(/\D/g,"");const syncedGuides=savedGuides.map(guide=>guide.name===clean.name||String(guide.phone||"").replace(/\D/g,"")===cleanPhone?{...guide,name:clean.name,phone:clean.phone,identity:clean.identity,photo:persisted.photo}:guide);appStorage.setItem("patikayolcusu-guides",JSON.stringify(syncedGuides));clubs.forEach(club=>appStorage.setItem(`patikayolcusu-club-member-update:${club}`,JSON.stringify({...update,photo:persisted.photo,club})));const previousNotices=JSON.parse(appStorage.getItem("patikayolcusu-club-admin-notifications")||"[]");const notice={id:update.id,kind:"member-profile-update",name:clean.name,message:`${clean.name} profil bilgilerini güncelledi. Güncel bilgiler kulüp üye kaydına işlendi.`,clubs,updatedAt:update.updatedAt};appStorage.setItem("patikayolcusu-club-admin-notifications",JSON.stringify([notice,...(Array.isArray(previousNotices)?previousNotices:[])].slice(0,50)));setParticipantProfile(persisted);window.dispatchEvent(new CustomEvent("patikayolcusu-member-profile-updated",{detail:{...update,photo:persisted.photo,profile:persisted}}));window.dispatchEvent(new Event("patikayolcusu-club-admin-notifications-updated"));notify(syncError?`Bu cihazda kaydedildi, sunucuya eşitlenemedi: ${syncError}`:linkedToClub?"Profil, kimlik bilgisi ve fotoğraf kulüp kaydıyla güvenli biçimde eşitlendi":"Profil hesabınızla eşitlendi; rehber kaydına bağlamak için daveti kabul edip doğrulanmış telefonla giriş yapın") }catch{notify("Değişiklikler kaydedilemedi · Fotoğrafı küçültüp yeniden deneyin")}};
  if(role!=="club") return <div className={`page narrow participant-profile-page${participantPanel==="details"?" participant-profile-details-page":""}`}>
    {participantPanel&&<button className="detail-back" onClick={()=>setParticipantPanel(null)}>{language==="en"?"← Back to profile":"← Profile dön"}</button>}
    {!participantPanel&&<><div className="profile-hero"><div className="profile-avatar participant-main-avatar">{(participantProfile.photo.startsWith("data:")?participantProfile.photo:accountPhoto)?<><span className="profile-avatar-fallback" aria-hidden="true">{participantProfile.name.split(" ").map(part=>part[0]).join("").slice(0,2)}</span><img src={participantProfile.photo.startsWith("data:")?participantProfile.photo:accountPhoto} alt=""/></>:participantProfile.name.split(" ").map(part=>part[0]).join("").slice(0,2)}</div><h1>{participantProfile.name}</h1><p>{language==="en"?"Nature hiker · 18 hikes":"Doğa yolcusu · 18 yürüyüş"}</p></div><div className="settings participant-settings"><button onClick={()=>setParticipantPanel("details")}><ProfileMenuIcon name="profile"/><span>{language==="en"?"My profile details":"Profil bilgilerim"}</span><b>›</b></button><button onClick={()=>setParticipantPanel("history")}><ProfileMenuIcon name="history"/><span>{language==="en"?"My hike history":"Yürüyüş geçmişim"}</span><b>›</b></button><button onClick={()=>setParticipantPanel("routes")}><ProfileMenuIcon name="routes"/><span>{language==="en"?"My routes":"Rotalarım"}</span><b>›</b></button><button onClick={()=>setParticipantPanel("notifications")}><ProfileMenuIcon name="notifications"/><span>{language==="en"?"Notification settings":"Bildirim ayarları"}</span><b>›</b></button><button onClick={()=>{setParticipantPasswordError("");setParticipantPanel("privacy")}}><ProfileMenuIcon name="privacy"/><span>{language==="en"?"Change password":"Şifre değiştir"}</span><b>›</b></button><button onClick={()=>{setParticipantPanel("legal");setLegalPanel(null)}}><ProfileMenuIcon name="legal"/><span>{language==="en"?"Legal and Privacy":"Yasal ve Gizlilik"}</span><b>›</b></button></div></>}
    {participantPanel==="details"&&<section className="participant-profile-panel participant-profile-details"><p className="eyebrow">HESAP BİLGİLERİ</p><h1>Profil bilgilerim</h1><div className="participant-photo-editor"><div className="profile-avatar participant-edit-avatar">{(participantProfile.photo.startsWith("data:")?participantProfile.photo:accountPhoto)?<img src={participantProfile.photo.startsWith("data:")?participantProfile.photo:accountPhoto} alt="Profil fotoğrafı önizlemesi"/>:participantProfile.name.split(" ").map(part=>part[0]).join("").slice(0,2)}</div><div><strong>Profil fotoğrafı</strong><small>JPG, PNG veya WebP · En fazla 5 MB</small><div className="participant-photo-actions"><label className="photo-upload"><input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>chooseParticipantPhoto(e.target.files?.[0])}/>{participantProfile.photo?"Fotoğrafı değiştir":"Fotoğraf ekle"}</label>{participantProfile.photo&&<button type="button" className="remove-participant-photo" onClick={()=>setParticipantProfile(current=>({...current,photo:""}))}>Kaldır</button>}</div></div></div><form className="participant-form" onSubmit={saveParticipantProfile}><label>Ad Soyad<input value={participantProfile.name} onChange={e=>setParticipantProfile({...participantProfile,name:e.target.value})}/></label><label>{language==="en"?"Gender":"Cinsiyet"}<select value={participantProfile.gender} onChange={e=>changeParticipantGender(e.target.value)}><option value="">{language==="en"?"Select":"Seçiniz"}</option><option value="female">{language==="en"?"Female":"Kadın"}</option><option value="male">{language==="en"?"Male":"Erkek"}</option></select></label><div className="profile-phone-row"><label>Ülke<select value={participantProfile.countryCode} onChange={e=>setParticipantProfile({...participantProfile,countryCode:e.target.value,identity:""})}>{clubCountries.map(country=><option key={country.isoCode} value={country.isoCode}>{country.flag} {country.label} (+{String(country.phonecode).replace(/^\+/,"")})</option>)}</select></label><label>Telefon numarası<div className="international-phone-field"><span>{participantDialCode}</span><input value={participantProfile.phoneNational} onChange={e=>setParticipantProfile({...participantProfile,phoneNational:e.target.value.replace(/[^\d\s()-]/g,"")})} inputMode="tel" autoComplete="tel-national" placeholder="Telefon numarası"/></div></label></div><label>{participantIdentityLabel}<input value={participantProfile.identity} maxLength={participantIdentityMaxLength} onChange={e=>setParticipantProfile({...participantProfile,identity:participantProfile.countryCode==="TR"?e.target.value.replace(/\D/g,""):e.target.value.replace(/[^\p{L}\p{N}\s-]/gu,"")})} inputMode={participantProfile.countryCode==="TR"?"numeric":"text"}/></label><label>E-posta<input value={participantProfile.email} onChange={e=>setParticipantProfile({...participantProfile,email:e.target.value})} type="email"/></label><div className="club-sync-note"><b>✓ Kulüplerle otomatik güncelleme</b><span>Kaydettiğiniz profil bilgileri bağlı kulüplerde güncellenir ve kulüp yönetimine bildirim gönderilir.</span></div><button type="submit" className="primary">Kaydet</button></form></section>}
    {participantPanel==="history"&&<section className="participant-profile-panel participant-history-panel"><header className="history-nature-banner"><p className="eyebrow">TAMAMLANAN ETKİNLİKLER</p><h1>Yürüyüş geçmişim</h1><p className="panel-desc">{language==="en"?"Open a completed hike on the map or start walking it again.":"Tamamlanan yürüyüşün haritasını açabilir veya aynı rotada yeniden yürüyüş başlatabilirsiniz."}</p></header><div className="history-list visual-history-list">{pendingHistoryRoutes.length===0?<p className="history-complete">{language==="en"?"✓ No completed hikes remain in history.":"✓ Yürüyüş geçmişinde tamamlanmış kayıt kalmadı."}</p>:pendingHistoryRoutes.map(route=>{const mapPoints=savedRouteMapPoints(route);const locale=language==="en"?"en-US":"tr-TR";const completedAt=new Date(route.completedAt);const activityLabel=route.activity==="bike"?(language==="en"?"Cycling":"Bisiklet"):route.activity==="run"?(language==="en"?"Running":"Koşu"):(language==="en"?"Walking":"Yürüyüş");return <article className="history-journal-card" key={route.id}><div className="history-journal-map">{mapPoints.length>1?<RealRouteMap points={mapPoints} interactive={false}/>:<span>⌁</span>}<i>{activityLabel.toLocaleUpperCase(locale)}</i><em><span aria-hidden="true">◷</span> {new Intl.DateTimeFormat(locale,{dateStyle:"medium"}).format(completedAt)}</em></div><div className="history-journal-body"><strong className="history-journal-name">{route.name}</strong><small className="history-journal-date"><svg className="history-journal-calendar" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg><span>{new Intl.DateTimeFormat(locale,{dateStyle:"long"}).format(completedAt)}</span></small><div className="history-journal-stats"><span><RouteStatIcon name="distance"/><span><small>{language==="en"?"Distance":"Mesafe"}</small><b>{route.distanceKm.toLocaleString(locale)} km</b></span></span><span><RouteStatIcon name="steps"/><span><small>{language==="en"?"Steps":"Adım"}</small><b>{routeSteps(route).toLocaleString(locale)}</b></span></span><span><RouteStatIcon name="time"/><span><small>{language==="en"?"Moving":"Hareket"}</small><b>{formatDurationForLanguage(route.movingDurationSeconds||route.durationSeconds,language)}</b></span></span><span><RouteStatIcon name="speed"/><span><small>{language==="en"?"Avg. speed":"Ort. Hız"}</small><b>{(route.averageSpeedKmh||0).toLocaleString(locale)} km/sa</b></span></span><span><RouteStatIcon name="speed"/><span><small>{language==="en"?"Highest":"En Yüksek"}</small><b>{(route.maxSpeedKmh||0).toLocaleString(locale)} km/sa</b></span></span><span><RouteStatIcon name="elevation"/><span><small>{language==="en"?"Elevation":"İrtifa"}</small><b>↑ {Math.round(route.elevationGainM||0)} m</b></span></span></div><div className="history-journal-actions"><button type="button" className="save-personal-route" onClick={()=>setSelectedParticipantRoute(route)}><span aria-hidden="true">⌖</span> {language==="en"?"Map":"Harita"}</button><button type="button" className="review-walk" disabled={reviewedEvents.includes(route.name)} onClick={()=>setReviewEvent(route.name)}>{reviewedEvents.includes(route.name)?(language==="en"?"✓ Reviewed":"✓ Değerlendirildi"):(language==="en"?"★ Review":"★ Değerlendir")}</button>{!route.sharedReport&&<button type="button" className="history-delete-button" onClick={()=>setHistoryDeleteRoute(route)}><span aria-hidden="true">×</span> {language==="en"?"Delete":"Sil"}</button>}</div></div></article>})}</div>{selectedParticipantRoute&&createPortal(<div className="modal-back"><section className="route-archive participant-route-detail"><SavedRouteDetails route={selectedParticipantRoute} participantReport onClose={()=>setSelectedParticipantRoute(null)} onSave={()=>void saveParticipantRouteGpx(selectedParticipantRoute)}/></section></div>,document.body)}</section>}
    {participantPanel==="routes"&&<section className="participant-profile-panel participant-saved-routes"><p className="eyebrow">{language==="en"?"SAVED ROUTES":"KAYITLI ROTALAR"}</p><h1>{language==="en"?"My routes":"Rotalarım"}</h1><p className="panel-desc">{language==="en"?"Your saved routes and completed walk reports are kept in your account and follow you across devices.":"Kayıtlı rotalarınız ve tamamlanan yürüyüş raporlarınız hesabınızda saklanır, cihaz değiştirince de erişilebilir."}</p><label className="participant-route-search"><span aria-hidden="true">⌕</span><input value={participantRouteQuery} onChange={event=>setParticipantRouteQuery(event.target.value)} placeholder={language==="en"?"Search by route name":"Rota adına göre ara"} aria-label={language==="en"?"Search routes by name":"Rotaları isimden ara"}/>{participantRouteQuery&&<button type="button" onClick={()=>setParticipantRouteQuery("")} aria-label={language==="en"?"Clear search":"Aramayı temizle"}>×</button>}</label>{participantRoutes.length===0?<p className="archive-empty">{language==="en"?"You have not saved any routes yet.":"Henüz kaydettiğiniz bir rota yok."}</p>:filteredParticipantRoutes.length===0?<p className="archive-empty">{language==="en"?"No routes match this name.":"Bu isimle eşleşen rota bulunamadı."}</p>:<div className="route-journal-list">{filteredParticipantRoutes.map(route=>{const mapPoints=savedRouteMapPoints(route);const activity=route.activity||"walk";const difficulty=savedRouteDifficulty(route);const difficultyClass=difficulty==="Kolay"?"easy":difficulty==="Orta"?"moderate":"hard";const activityLabel=activity==="bike"?(language==="en"?"Cycling":"Bisiklet"):activity==="run"?(language==="en"?"Running":"Koşu"):(language==="en"?"Walking":"Yürüyüş");const statusLabel=route.status==="draft"?(language==="en"?"Draft":"Taslak"):route.status==="completed"?(language==="en"?"Completed walk":"Tamamlanan yürüyüş"):(language==="en"?"Saved route":"Kayıtlı rota");const locale=language==="en"?"en-US":"tr-TR";return <article key={route.routeKey||route.id} className="route-journal-card"><div className="route-journal-map" aria-hidden="true">{mapPoints.length>1?<RealRouteMap points={mapPoints} interactive={false} layer={savedRouteMapLayer(route)} showAttribution={false}/>:<span>⌁</span>}</div><div className="route-journal-surface"><header className="route-journal-head"><span className="route-journal-symbol" role="img" aria-label={activityLabel}>{routeActivityIcon[activity]}</span><div className="route-journal-title"><strong>{route.name}</strong><small><svg className="route-journal-calendar" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg><span>{statusLabel} · {new Intl.DateTimeFormat(locale,{dateStyle:"medium"}).format(new Date(route.completedAt))}</span></small></div><span className="route-journal-activity">{activityLabel}</span></header><div className="route-journal-stats"><span className="stat-distance"><RouteStatIcon name="distance"/><span><small>{language==="en"?"Distance":"Mesafe"}</small><b>{route.distanceKm.toLocaleString(locale)} km</b></span></span><span className="stat-time"><RouteStatIcon name="time"/><span><small>{language==="en"?"Time":"Süre"}</small><b>{formatDurationForLanguage(route.durationSeconds,language)}</b></span></span><span className="stat-steps"><RouteStatIcon name="steps"/><span><small>{language==="en"?"Steps":"Adım"}</small><b>{activity==="bike"?"—":routeSteps(route).toLocaleString(locale)}</b></span></span><span className="stat-speed"><RouteStatIcon name="speed"/><span><small>{language==="en"?"Average speed":"Ort. hız"}</small><b>{(route.averageSpeedKmh||0).toLocaleString(locale)} km/sa</b></span></span><span className="stat-elevation"><RouteStatIcon name="elevation"/><span><small>{language==="en"?"Elevation":"İrtifa"}</small><b>{route.elevationProfile?.length?`↑ ${Math.round(route.elevationGainM||0)} m`:(language==="en"?"No data":"Veri yok")}</b></span></span><span className="stat-difficulty"><RouteStatIcon name="difficulty"/><span><small>{language==="en"?"Difficulty":"Zorluk"}</small><b className={`route-difficulty ${difficultyClass}`}>{language==="en"?({Kolay:"Easy",Orta:"Moderate",Zor:"Hard"})[difficulty]:difficulty}</b></span></span><span className="stat-direction"><RouteStatIcon name="direction"/><span><small>{language==="en"?"Direction":"Yön"}</small><b>{route.routeType==="Gidiş-dönüş"?(language==="en"?"Round trip":"Gidiş-dönüş"):(language==="en"?"One way":"Tek yön")}</b></span></span></div><div className="route-journal-actions"><button type="button" className="route-journal-details" onClick={()=>setSelectedParticipantRoute(route)}>{language==="en"?"Reports":"Raporlar"} <span aria-hidden="true">›</span></button>{!route.sharedReport&&route.canDelete!==false&&<button type="button" className="route-journal-delete" onClick={()=>setArchiveDeleteRoute(route)}><span aria-hidden="true">×</span> {language==="en"?"Delete":"Sil"}</button>}</div></div></article>;})}</div>}{selectedParticipantRoute&&createPortal(<div className="modal-back"><section className="route-archive participant-route-detail"><SavedRouteDetails route={selectedParticipantRoute} participantReport onClose={()=>setSelectedParticipantRoute(null)} onSave={()=>void saveParticipantRouteGpx(selectedParticipantRoute)}/></section></div>,document.body)}</section>}
    {participantPanel==="notifications"&&<section className="participant-profile-panel participant-notification-settings"><p className="eyebrow">TERCİHLER</p><h1>Bildirim ayarları</h1><div className="toggle-list participant-toggle-list">{[["event","Etkinlik bildirimleri","Yeni yürüyüşler ve katılım durumu"],["club","Kulüp duyuruları","Kulübün gönderdiği toplu mesajlar"],["safety","Güvenlik uyarıları","SOS ve canlı yürüyüş bildirimleri"]].map(([key,title,desc])=><label key={key}><NotificationSettingIcon kind={key as "event"|"club"|"safety"}/><span className="notification-setting-copy"><strong>{title}</strong><small>{desc}</small></span><input type="checkbox" checked={participantAlerts[key as keyof typeof participantAlerts]} onChange={e=>{const next={...participantAlerts,[key]:e.target.checked};setParticipantAlerts(next);void persistUserPreference("participantAlerts",next).then(ok=>notify(ok?"Bildirim tercihi kaydedildi":"Bildirim tercihi bu cihazda kaydedildi · Sunucuya eşitlenemedi"))}}/></label>)}</div></section>}
    {!participantPanel&&!canManageClub&&<><ClubChooser/><ClubAccessPanel/></>}
    {participantPanel==="privacy"&&<section className="participant-profile-panel participant-password-settings"><p className="eyebrow">HESAP GÜVENLİĞİ</p><h1>Şifre değiştir</h1><form className="password-form" onSubmit={changeParticipantPassword}><label>Yeni şifre<input type="password" autoComplete="new-password" value={passwords.next} onChange={e=>setPasswords({...passwords,next:e.target.value})} placeholder="En az 8 karakter"/></label><label>Yeni şifre tekrar<input type="password" autoComplete="new-password" value={passwords.repeat} onChange={e=>setPasswords({...passwords,repeat:e.target.value})}/></label>{participantPasswordError&&<p className="auth-error" role="alert">{participantPasswordError}</p>}<button type="submit" className="primary" disabled={participantPasswordBusy}>{participantPasswordBusy?"Güncelleniyor…":"Şifreyi güncelle"}</button></form></section>}
    {participantPanel==="legal"&&<LegalPrivacyPanel language={language} panel={legalPanel} setPanel={setLegalPanel} consents={consents} setConsents={next=>{setConsents(next);void persistUserPreference("consents",next).then(ok=>notify(ok?"İzin tercihiniz kaydedildi":"İzin tercihiniz bu cihazda kaydedildi · Sunucuya eşitlenemedi"))}} deleteConfirm={deleteAccountConfirm} setDeleteConfirm={setDeleteAccountConfirm}/>} 
    {historyDeleteRoute&&<Modal danger title={language==="en"?"Remove from hike history?":"Yürüyüş geçmişinden kaldırılsın mı?"} text={language==="en"?`“${historyDeleteRoute.name}” will be removed from the completed hikes list and will not be saved to your personal route archive.`:`“${historyDeleteRoute.name}” üstteki tamamlanan yürüyüşler listesinden kaldırılacak. Kişisel rota arşivinize kaydedilmeyecek.`} confirm={language==="en"?"Yes, remove from history":"Evet, geçmişten kaldır"} cancelLabel={language==="en"?"Cancel":"Vazgeç"} onCancel={()=>setHistoryDeleteRoute(null)} onConfirm={removeHistoryRoute}/>}
    {archiveDeleteRoute&&<Modal danger title={language==="en"?"Delete saved route?":"Kayıtlı rota silinsin mi?"} text={language==="en"?`“${archiveDeleteRoute.name}” will be deleted from your route archive and route planner. This cannot be undone.`:`“${archiveDeleteRoute.name}” rota arşivinizden ve rota oluşturma kayıtlarınızdan silinecek. Bu işlem geri alınamaz.`} confirm={language==="en"?"Yes, delete route":"Evet, rotayı sil"} cancelLabel={language==="en"?"Cancel":"Vazgeç"} onCancel={()=>setArchiveDeleteRoute(null)} onConfirm={removeArchivedRoute}/>} 
    {reviewEvent&&<ReviewModal event={reviewEvent} value={reviewForm} onChange={setReviewForm} onCancel={()=>setReviewEvent("")} onSubmit={submitReview}/>} 
  </div>;
  return <div className={`page club-profile-page ${profileTab==="guides"?"club-guides-page":profileTab==="notifications"?"club-notifications-page":profileTab==="security"?"club-security-page":profileTab==="social"?"club-social-page":""}`}>
    <div className="club-profile-identity"><div className="profile-avatar club-profile-main-logo">{clubImage?<img src={clubImage} alt={`${clubProfile.name} logosu`}/>:<span>＋</span>}</div><div><p className="eyebrow">KULÜP PROFİLİ</p><h1>{clubProfile.name}</h1><small>{clubProfile.country} · {clubProfile.province} · {clubProfile.district}</small></div></div>
    <div className="club-profile-switcher"><ClubChooser/></div>
    <nav className="profile-tabs club-profile-menu" aria-label="Profil yönetimi bölümleri">{([['club-info','Kulüp Bilgileri','club'],['password','Şifre değiştir','security'],['assistants','Yönetici yardımcıları','guides'],['social','Sosyal Medya','social'],['notifications','Bildirimler','notifications'],['guides','Rehber','guides'],['security','Güvenlik','security'],['performance','Performans','performance']] as [ClubProfileTab,string,ProfileMenuIconName][]).map(([id,label,icon])=><button key={id} className={profileTab===id?'active':''} onClick={()=>setProfileTab(current=>current===id?null:id)} aria-expanded={profileTab===id}><ProfileMenuIcon name={icon}/><span>{label}</span><i>{profileTab===id?'⌃':'›'}</i></button>)}</nav>
    {profileTab==="password"&&<ClubPasswordForm onChangePassword={onChangePassword}/>}{profileTab==="assistants"&&<ClubAccessPanel management/>}
    {profileTab==="club-info"&&<section className="profile-panel club-info-settings-panel"><div className="club-photo-block"><div className="profile-avatar club-upload-avatar">{(clubImage||legacyClubImage)?<img src={clubImage||legacyClubImage} alt={`${clubProfile.name} profil resmi`}/>:<span>＋</span>}</div><div><h2>Kulüp logosu</h2><p>Logo tek bir ortak sunucu kaydında saklanır ve tüm cihazlarda aynı gösterilir. JPG veya PNG, en fazla 5 MB.</p>{!clubImage&&legacyClubImage&&<p className="legacy-club-logo-note">Bu cihazda eski bir logo kayıtlı. Tüm cihazlarda kullanmak için ortak kaynağa aktarın.</p>}<div className="photo-actions"><label className="photo-upload"><input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>chooseImage(e.target.files?.[0])}/>{clubImage?'Logoyu değiştir':'Kulüp logosu yükle'}</label>{!clubImage&&legacyClubImage&&<button type="button" onClick={uploadLegacyClubImage}>Bu logoyu tüm cihazlarla eşitle</button>}{clubImage&&<button type="button" onClick={removeImage}>Kaldır</button>}</div></div></div><div className="club-profile-fields"><div className="club-section-heading"><strong>Kulüp bilgileri</strong><small>Yöneticiye değil, kulübün kendisine ait bilgileri girin.</small></div><label>Kulüp adı<input value={clubProfile.name} onChange={e=>updateClubName(e.target.value)}/></label><label>Ana yönetici adı soyadı<input autoComplete="name" maxLength={120} value={clubProfile.managerName||""} onChange={e=>editClubProfile({managerName:e.target.value})} placeholder="Ad soyad"/><small>Bu alan iletişim bilgisidir. İsim değiştirmek yönetici yetkisini devretmez.</small></label><label>Kulüp hakkında<textarea value={clubProfile.description} onChange={e=>editClubProfile({description:e.target.value})}/></label><div className="profile-phone-row"><label>Ülke<select value={clubPhoneCountry.isoCode} onChange={e=>editClubProfile({phoneCountryCode:e.target.value})}>{clubCountries.map(country=><option key={`phone-${country.isoCode}`} value={country.isoCode}>{country.flag} {country.label} (+{String(country.phonecode).replace(/^\+/,"")})</option>)}</select></label><label>Kulüp telefon numarası<div className="international-phone-field"><span>{clubPhoneDialCode}</span><input value={clubProfile.phoneNational||""} onChange={e=>editClubProfile({phoneNational:e.target.value.replace(/[^\d\s()-]/g,"")})} inputMode="tel" autoComplete="tel-national" placeholder="Telefon numarası"/></div></label></div><label>Kulüp e-posta adresi<input type="email" value={clubProfile.email} onChange={e=>editClubProfile({email:e.target.value})}/></label><div className="two social-profile-fields"><label>Instagram hesabı<input value={clubProfile.instagram||""} onChange={e=>editClubProfile({instagram:e.target.value})} placeholder="@kuluphesabi"/></label><label>Facebook sayfası<input value={clubProfile.facebook||""} onChange={e=>editClubProfile({facebook:e.target.value})} placeholder="facebook.com/kuluphesabi"/></label></div><div className="club-profile-location"><label>{language==="en"?"Country":"Ülke"}<select value={clubCountryCode} onChange={e=>{const item=clubCountries.find(country=>country.isoCode===e.target.value);editClubProfile({country:item?.label||"",province:"",district:""})}} autoComplete="country-name"><option value="">{language==="en"?"Select country":"Ülke seçin"}</option>{clubCountries.map(item=><option key={item.isoCode} value={item.isoCode}>{item.label}</option>)}</select></label><label>{language==="en"?"State / Province":"İl / Eyalet"}<select value={clubStateCode} disabled={!clubCountryCode} onChange={e=>{const item=clubStates.find(state=>state.isoCode===e.target.value);editClubProfile({province:item?.name||"",district:""})}}><option value="">{language==="en"?"Select state or province":"İl veya eyalet seçin"}</option>{clubStates.map(item=><option key={item.isoCode} value={item.isoCode}>{item.name}</option>)}</select></label><label>{language==="en"?"District / City":"İlçe / Şehir"}<select value={clubProfile.district} disabled={!clubStateCode} onChange={e=>editClubProfile({district:e.target.value})}><option value="">{language==="en"?"Select district or city":"İlçe veya şehir seçin"}</option>{clubDistricts.map(item=><option key={`${item.name}-${item.latitude}-${item.longitude}`} value={item.name}>{item.name}</option>)}</select></label></div>{clubProfileSaveError&&<p role="alert" className="auth-error">{clubProfileSaveError}</p>}<button className="primary save-profile" onClick={saveClubProfile}>Kulüp bilgilerini kaydet</button></div></section>}
    {profileTab==="social"&&<section className="profile-panel social-poster-panel"><div className="social-poster-heading"><div><p className="eyebrow">ETKİNLİK TANITIMI</p><h2>Sosyal medya afişi</h2><p>Yayındaki etkinliğin bilgileri otomatik yerleştirilir. Afişi telefona kaydedin veya paylaşım menüsünden Instagram ve Facebook&apos;a gönderin.</p></div><span>▣</span></div>{socialEvents.length===0?<div className="social-event-empty"><b>Yayında etkinlik bulunmuyor</b><small>Önce Etkinlik bölümünden bir yürüyüş yayınlayın. Yayınlandığında bilgileri burada otomatik görünecek.</small></div>:<><div className="social-poster-settings"><label>Aktif etkinlik<select value={socialEventId||""} onChange={e=>{setSocialEventId(Number(e.target.value));setSocialPoster("")}}>{socialEvents.map(event=><option key={event.id} value={event.id}>{socialEventName(event.name)} · {socialEventDate(event)}</option>)}</select></label><div><span>Görsel ölçüsü</span><div className="social-format-switch"><button className={socialFormat==="story"?"active":""} onClick={()=>{setSocialFormat("story");setSocialPoster("")}}>Hikâye · 9:16</button><button className={socialFormat==="post"?"active":""} onClick={()=>{setSocialFormat("post");setSocialPoster("")}}>Gönderi · 4:5</button></div></div></div>{selectedSocialEvent&&<div className="social-event-source"><span>CANLI ETKİNLİK VERİSİ</span><strong>{socialEventName(selectedSocialEvent.name)}</strong><small>{socialEventDate(selectedSocialEvent)} · {selectedSocialEvent.time} · {selectedSocialEvent.routeDistanceKm?`${selectedSocialEvent.routeDistanceKm.toLocaleString(language==="en"?"en-US":"tr-TR",{maximumFractionDigits:1})} km`:`${selectedSocialEvent.capacity} ${language==="en"?"people":"kişi"}`} · {selectedSocialEvent.point}</small></div>}{selectedSocialEvent&&<div className="poster-photo-picker"><div><strong>Afişte kullanılacak fotoğraflar</strong><small>{selectedPosterPhotoIds.length}/2 {language==="en"?"selected · Tap a photo to select or remove it":"seçildi · Seçmek veya kaldırmak için fotoğrafa dokunun"}</small></div>{(selectedSocialEvent.photos||[]).length?<div className="poster-photo-grid">{(selectedSocialEvent.photos||[]).map(photo=>{const order=selectedPosterPhotoIds.indexOf(photo.id);return <button type="button" key={photo.id} className={order>=0?"selected":""} onClick={()=>togglePosterPhoto(photo.id)} aria-label={`${photo.name} ${language==="en"?(order>=0?"remove selection":"select photo"):(order>=0?"seçimini kaldır":"fotoğrafını seç")}`}><img src={photo.url} alt={photo.caption||photo.name}/>{order>=0&&<b>{order+1}</b>}<span>{photo.caption||photo.name}</span></button>})}</div>:<p className="poster-photo-empty">Bu etkinliğe henüz fotoğraf eklenmemiş.</p>}</div>}<button className="primary social-generate" onClick={makeSocialPoster} disabled={posterBusy}>{posterBusy?"Afiş hazırlanıyor…":"Afişi hazırla"}</button>{socialPoster&&<div className={`social-poster-result ${socialFormat}`}><img src={socialPoster} alt={`${selectedSocialEvent?.name||"Etkinlik"} sosyal medya afişi`}/><div><button onClick={downloadSocialPoster}>⇩ Telefona kaydet</button><button className="primary" onClick={shareSocialPoster}>↗ Instagram / Facebook&apos;ta paylaş</button></div><small>Instagram veya Facebook uygulaması yüklüyse telefonun paylaşım ekranında seçebilirsiniz.</small></div>}</>}</section>}
    {profileTab==="performance"&&<ClubPerformance reviews={reviews} language={language}/>}
    {profileTab==="guides"&&<section className="profile-panel club-guides-panel"><div className="panel-title"><div><h2>Kulüp rehberleri ve üyeleri</h2><p>{language==="en"?"Approved club members can be selected as lead guide or sweep for an event.":"Onaylı kulüp üyeleri etkinlikte ana rehber veya artçı olarak seçilebilir."}</p></div><button className="primary" onClick={()=>setAddUserOpen(true)}>＋ Ekle</button></div><div className="guide-list">{guides.map((guide,i)=>{const memberOnly=guide.clubMemberOnly||guide.guideEligible===false;const rejected=guide.invitationStatus==="rejected";const detail=memberOnly?(language==="en"?`${guide.phone||guide.email||""} · Club member · Participant`:`${guide.phone||guide.email||""} · Kulüp üyesi · Katılımcı`):rejected?(language==="en"?`${guide.phone} · Not added to the club`:`${guide.phone} · Kulübe eklenmedi`):guide.pending?(language==="en"?`${guide.phone} · Awaiting response`:`${guide.phone} · Yanıt bekleniyor`):i===0?(language==="en"?"Club manager · Lead guide":"Kulüp yöneticisi · Ana rehber"):(language==="en"?`${guide.phone||"Phone number not provided"} · Guide · Active`:`${guide.phone||"Telefon bilgisi kullanıcıda"} · Rehber · Aktif`);return <button type="button" className="guide-row" key={`${guide.name}-${guide.phone}`} onClick={()=>{setSelectedGuide({...guide});setDeleteGuideConfirm(false)}}><span className="mini-avatar guide-list-avatar">{guide.photo?<img src={guide.photo} alt=""/>:guide.name.split(' ').map(x=>x[0]).join('').slice(0,2)}</span><p><strong>{guide.name}</strong><small>{detail}</small></p><span className={memberOnly?"user-status active":rejected?"user-status rejected":guide.pending?"user-status pending":"user-status active"}>{memberOnly?(language==="en"?"Member":"Üye"):rejected?"Davet reddedildi":guide.pending?"Davet gönderildi":"Aktif"}</span><b className="guide-chevron">›</b></button>})}</div></section>}
    {profileTab==="notifications"&&<section className="profile-panel club-notification-settings"><h2>Bildirim tercihleri</h2><p className="panel-desc">Kulüp yönetimine hangi durumlarda bildirim geleceğini seçin.</p><div className="toggle-list">{([['eventApplication','Yeni etkinlik başvurusu','Telefon ve uygulama içi bildirim'],['attendanceChange','Katılım yanıtı değişikliği','Telefon ve uygulama içi bildirim'],['safetyAlerts','SOS ve güvenlik uyarıları','Her zaman açık tutulması önerilir.'],['routeSummary','Rota başlangıç ve bitiş özeti','Telefon ve uygulama içi bildirim']] as [keyof typeof clubNotificationPreferences,string,string][]).map(([key,title,description])=><label key={key}><span><strong>{title}</strong><small>{description}</small></span><input type="checkbox" aria-label={title} checked={clubNotificationPreferences[key]} onChange={event=>updateClubNotificationPreference(key,event.target.checked)}/></label>)}</div><div className="member-update-history"><h3>Üye profil güncellemeleri</h3>{memberUpdates.length?memberUpdates.map(item=><article key={item.id}><strong>{item.name}</strong><span>{item.message}</span><small>{new Intl.DateTimeFormat("tr-TR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(item.updatedAt))}</small></article>):<p className="member-update-empty">Henüz üye profil güncellemesi yok.</p>}</div></section>}
    {profileTab==="security"&&<section className="profile-panel security-panel"><div className="security-heading">{securityPanel&&<button className="security-back" onClick={()=>setSecurityPanel(null)}>← Geri</button>}<h2>{securityPanel?({admins:"Yönetici yetkileri",login:"Şifre ve giriş güvenliği",location:"Konum verisi saklama",sessions:"Aktif oturumlar"}[securityPanel]):"Gizlilik ve güvenlik"}</h2><p className="panel-desc">Kulüp hesabının erişim ve veri güvenliği ayarları.</p></div>
      {!securityPanel&&<><div className="security-summary"><span>✓ Güvenlik durumu</span><strong>Standart koruma</strong><small>İki adımlı doğrulama henüz etkin değil</small></div><div className="security-list"><button onClick={()=>setSecurityPanel("admins")}><span><strong>Yönetici yetkileri</strong><small>Kulüp paneline erişebilen kişileri yönetin</small></span><b>›</b></button><button onClick={()=>setSecurityPanel("login")}><span><strong>Şifre ve giriş güvenliği</strong><small>Şifrenizi değiştirin</small></span><b>›</b></button><button onClick={()=>setSecurityPanel("sessions")}><span><strong>Aktif oturumlar</strong><small>Hesabın açık olduğu cihazları kontrol edin</small></span><b>›</b></button><button onClick={()=>setSecurityPanel("location")}><span><strong>Konum verisi saklama</strong><small>Canlı yürüyüş kayıtlarının saklama süresini belirleyin</small></span><b>›</b></button></div></>}
      {securityPanel==="admins"&&<ClubAccessPanel management/>}
      {securityPanel==="login"&&<div className="security-detail"><div className="privacy-note">İki adımlı doğrulama henüz kullanılamıyor. Hesabınızı güçlü ve benzersiz bir şifreyle koruyun.</div><div className="password-form"><h3>Şifreyi değiştir</h3><label>Yeni şifre<input type="password" autoComplete="new-password" value={passwords.next} onChange={e=>setPasswords({...passwords,next:e.target.value})} placeholder="En az 8 karakter"/></label><label>Yeni şifre tekrar<input type="password" autoComplete="new-password" value={passwords.repeat} onChange={e=>setPasswords({...passwords,repeat:e.target.value})}/></label><button className="primary" onClick={()=>void changePassword()}>Şifreyi güncelle</button></div></div>}
      {securityPanel==="sessions"&&<div className="security-detail"><p>Bu cihazda ConnectTrail oturumunuz açık. Çıkış yapmak için profil menüsünü kullanın.</p></div>}
      {securityPanel==="location"&&<div className="security-detail"><label className="retention-field">Canlı konum kayıtlarını saklama süresi<select value={retentionDays} onChange={e=>{setRetentionDays(e.target.value);saveSecurity({retentionDays:e.target.value})}}><option value="7">7 gün</option><option value="30">30 gün</option><option value="90">90 gün</option><option value="0">Yürüyüş bitince sil</option></select><small>Süre dolduğunda konum kayıtları otomatik silinir. Etkinlik raporları korunur.</small></label><div className="privacy-note">⌁ Konum bilgileri yalnızca yürüyüş güvenliği ve olay incelemesi amacıyla kullanılır.</div></div>}
    </section>}
    {addUserOpen&&<div className="modal-back" role="dialog" aria-modal="true" aria-label="Kullanıcı ekle"><div className="modal add-user-modal"><span className="modal-icon">＋</span><h2>Kullanıcı ekle</h2><p>Kişiyi adı, e-posta adresi ve telefon numarasıyla ekleyin. E-posta otomatik gönderilmez; kullanıcı bu adresle hesap açıp giriş yaptığında daveti uygulamada görür.</p><div className="add-user-fields"><label>Ad Soyad<input autoFocus value={newUserName} onChange={e=>setNewUserName(e.target.value)} placeholder="Örn. Ayşe Yılmaz"/></label><label>E-posta adresi<input type="email" autoComplete="email" inputMode="email" value={newUserEmail} onChange={e=>setNewUserEmail(e.target.value)} placeholder="rehber@example.com"/></label><div className="profile-phone-row"><label>Ülke<select value={newUserCountryCode} onChange={e=>setNewUserCountryCode(e.target.value)}>{clubCountries.map(country=><option key={country.isoCode} value={country.isoCode}>{country.flag} {country.label} (+{String(country.phonecode).replace(/^\+/,"")})</option>)}</select></label><label>Telefon numarası<div className="international-phone-field"><span>{newUserDialCode}</span><input type="tel" inputMode="tel" autoComplete="tel-national" value={newUserPhone} onChange={e=>setNewUserPhone(e.target.value.replace(/[^\d\s()-]/g,""))} placeholder="Telefon numarası"/></div></label></div></div><div className="self-complete-note"><b>Kullanıcının tamamlayacağı bilgiler</b><span>T.C. kimlik · Profil resmi · Üyelik bilgileri</span></div><button className="primary" onClick={addUser}>Ekle ve daveti oluştur</button><button className="cancel" onClick={()=>{setAddUserOpen(false);setNewUserName("");setNewUserEmail("");setNewUserCountryCode("TR");setNewUserPhone("")}}>Vazgeç</button></div></div>}
    {selectedGuide&&!deleteGuideConfirm&&<div className="modal-back" role="dialog" aria-modal="true" aria-label="Kullanıcı bilgileri"><div className="modal guide-detail-modal"><span className="mini-avatar guide-detail-avatar">{selectedGuide.photo?<img src={selectedGuide.photo} alt={`${selectedGuide.name} profil fotoğrafı`}/>:selectedGuide.name.split(' ').map(x=>x[0]).join('').slice(0,2)}</span><h2>{selectedGuide.name}</h2><p>{selectedGuide.clubMemberOnly||selectedGuide.guideEligible===false?"Kulüp üyesi · Rehber olarak görevlendirilmedi":selectedGuide.invitationStatus==="rejected"?"Daveti reddetti · Kulübe eklenmedi":selectedGuide.pending?"Davet yanıtı bekleniyor":"Kayıtlı rehber · Aktif"}</p><div className="guide-detail-fields"><div><small>AD SOYAD</small><strong>{selectedGuide.name}</strong></div><div><small>E-POSTA ADRESİ</small><strong>{selectedGuide.email||"E-posta eklenmedi"}</strong></div><div><small>TELEFON NUMARASI</small><strong>{selectedGuide.phone||"Kullanıcı henüz eklemedi"}</strong></div><div><small>T.C. KİMLİK NUMARASI</small><strong>{selectedGuide.identity|| (selectedGuide.invitationStatus==="rejected"?"Paylaşılmadı":"Kullanıcı henüz paylaşmadı")}</strong></div><div><small>DURUM</small><strong>{selectedGuide.invitationStatus==="rejected"?"Davet reddedildi":selectedGuide.pending?"Davet gönderildi":"Aktif"}</strong></div></div>{selectedGuide.invitationStatus==="rejected"&&<button className="primary" onClick={()=>resendInvitation(selectedGuide)}>Tekrar davet gönder</button>}{isCurrentUserManager&&!selectedGuide.clubMemberOnly&&selectedGuide.guideEligible!==false?<button className="danger-btn" onClick={requestGuideDelete}>Kişiyi Sil</button>:<div className="manager-only-note">⌁ Kulüp üyesi kaydı, rehber davetinden ayrı yönetilir.</div>}<button className="cancel" onClick={()=>setSelectedGuide(null)}>Kapat</button></div></div>}
    {deleteGuideConfirm&&selectedGuide&&<Modal title="Kişi silinsin mi?" text={`${selectedGuide.name} kullanıcı listesinden kalıcı olarak kaldırılacak. Bu işlem geri alınamaz.`} confirm="Evet, kişiyi sil" danger onConfirm={deleteGuide} onCancel={()=>setDeleteGuideConfirm(false)} cancelLabel="Vazgeç"/>}
    {adminRoleOpen&&<div className="modal-back" role="dialog" aria-modal="true" aria-label="Yönetici görevlendir"><div className="modal admin-picker-modal"><span className="modal-icon">♧</span><h2>{adminRoleOpen==="manager"?"Yönetici seç":"Yönetici yardımcısı seç"}</h2><p>Kulübün kayıtlı ve aktif rehberlerinden birini seçin.</p><div className="admin-guide-list">{guides.filter(guide=>!guide.pending&&guide.guideEligible!==false).map(guide=><label key={`${adminRoleOpen}-${guide.name}`} className={selectedAdmin===guide.name?"selected":""}><input type="radio" name="admin-guide" value={guide.name} checked={selectedAdmin===guide.name} onChange={()=>setSelectedAdmin(guide.name)}/><span className="mini-avatar">{guide.name.split(' ').map(x=>x[0]).join('').slice(0,2)}</span><span><strong>{guide.name}</strong><small>Rehber · Aktif</small></span><b>{selectedAdmin===guide.name?"✓":""}</b></label>)}</div><div className="admin-transfer-note">{adminRoleOpen==="manager"?"Yönetici değiştiğinde kulübün tüm yönetim yetkileri seçilen rehbere devredilir.":"Yardımcı yönetici etkinlik ve katılımcı yönetimi yetkisini alır."}</div><button className="primary" onClick={assignAdmin}>{adminRoleOpen==="manager"?"Görevi devret ve onayla":"Yardımcı olarak ata"}</button><button className="cancel" onClick={()=>setAdminRoleOpen(null)}>Vazgeç</button></div></div>}
  </div>
}

function LegalPrivacyPanel({language,panel,setPanel,consents,setConsents,deleteConfirm,setDeleteConfirm}:{language:"tr"|"en";panel:LegalPanel;setPanel:(p:LegalPanel)=>void;consents:{liveLocation:boolean;backgroundLocation:boolean;health:boolean;clubSharing:boolean;promotional:boolean;whatsapp:boolean};setConsents:(v:typeof consents)=>void;deleteConfirm:boolean;setDeleteConfirm:(v:boolean)=>void}) {
  const [deletingAccount,setDeletingAccount]=useState(false);
  const [deletePassword,setDeletePassword]=useState("");
  const [deleteError,setDeleteError]=useState("");
  const deleteAccount=async()=>{
    if(deletingAccount)return;
    if(!deletePassword){setDeleteError("Hesabınızı silmek için şifrenizi girin.");return;}
    setDeletingAccount(true);setDeleteError("");
    try{
      const response=await apiFetch("/api/auth/account",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({password:deletePassword})});
      const data=await response.json().catch(()=>({})) as {error?:string};
      if(!response.ok)throw new Error(data.error||"Hesap silinemedi.");
      clearUserLocalData();
      try{
        appStorage.removeItem(SUPABASE_SESSION_KEY);
        appStorage.removeItem("patikayolcusu-account-type");
        appStorage.removeItem("patikayolcusu-active-view");
      }catch{}
      setDeleteConfirm(false);
      window.location.reload();
    }catch(error){
      setDeleteError(error instanceof Error?error.message:"Hesap silinemedi.");
    }finally{setDeletingAccount(false)}
  };
  const content=legalContent[language];
  const items=content.menu;
  if(!panel)return <section className="participant-profile-panel legal-panel legal-nature-panel"><p className="eyebrow">AYARLAR</p><h1>Yasal ve Gizlilik</h1><p className="legal-lead">Verilerinizin nasıl kullanıldığını inceleyin ve tercihlerinizi yönetin.</p><div className="security-list participant-security-list legal-settings-list">{items.map(item=><button key={item.id} onClick={()=>setPanel(item.id)}><LegalItemIcon kind={item.id}/><span><strong>{item.title}</strong><small>{item.description}</small></span><b aria-hidden="true">›</b></button>)}</div><small className="legal-version">{content.lastUpdated}</small></section>;
  const back=<button className="detail-back" onClick={()=>setPanel(null)}>{content.back}</button>;
  const document=panel==="terms"?content.terms:panel==="privacy"?content.privacy:panel==="kvkk"?content.kvkk:null;
  if(document)return <section className="participant-profile-panel legal-document">{back}<h1>{document.title}</h1>{document.warning&&<div className="beta-legal-warning">{document.warning}</div>}{document.sections.map((section,sectionIndex)=><Fragment key={`${sectionIndex}-${section.title}`}><h3>{section.title}</h3>{section.paragraphs?.map((paragraph,index)=><p key={index}>{paragraph}</p>)}{section.bullets&&<ul className="legal-list">{section.bullets.map((item,index)=><li key={index}>{item}</li>)}</ul>}</Fragment>)}</section>;
  if(panel==="consent"){const consent=content.consent;return <section className="participant-profile-panel legal-document">{back}<h1>{consent.title}</h1>{consent.intro.map((paragraph,index)=><p key={index}>{paragraph}</p>)}<div className="toggle-list legal-toggles">{consent.toggles.map(item=><label key={item.key}><span><strong>{item.title}</strong><small>{item.description}</small></span><input type="checkbox" checked={consents[item.key]} onChange={e=>setConsents({...consents,[item.key]:e.target.checked})}/></label>)}</div><h3>{consent.notesTitle}</h3>{consent.notes.map((note,index)=><p key={index}>{note}</p>)}</section>;}
  return <section className="participant-profile-panel legal-document">{back}<h1>Verilerim ve Hesabım</h1><div className="data-actions"><button className="delete-data" onClick={()=>{setDeletePassword("");setDeleteError("");setDeleteConfirm(true)}}><strong>Hesabımı ve verilerimi sil</strong><small>Üyelikleri ve kişisel verileri silme talebi</small></button></div>{deleteConfirm&&<div className="delete-confirm"><strong>Hesabınız kalıcı olarak silinsin mi?</strong><p>Bu işlem geri alınamaz. Hesabınız, kulüp üyelikleriniz, etkinlik yanıtlarınız, sağlık/konum kayıtlarınız ve fotoğraflarınız silinir. Sahibi olduğunuz kulüpte başka aktif üye varsa silme işlemi engellenir.</p><label>Şifrenizi doğrulayın<input type="password" autoComplete="current-password" value={deletePassword} onChange={e=>{setDeletePassword(e.target.value);if(deleteError)setDeleteError("")}} placeholder="Hesap şifreniz" disabled={deletingAccount}/></label>{deleteError&&<p className="auth-error" role="alert">{deleteError}</p>}<button disabled={deletingAccount} onClick={()=>void deleteAccount()}>{deletingAccount?"Siliniyor…":"Hesabımı kalıcı olarak sil"}</button><button disabled={deletingAccount} onClick={()=>{setDeleteConfirm(false);setDeletePassword("");setDeleteError("")}}>Vazgeç</button></div>}</section>;
}

function LegalItemIcon({kind}:{kind:Exclude<LegalPanel,null>}) {
  const paths:Record<Exclude<LegalPanel,null>,React.ReactNode>={
    terms:<><path d="M7 3.8h7l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5.3a1.5 1.5 0 0 1 1-1.5Z"/><path d="M14 4v4h4M9 12h6M9 16h6"/></>,
    privacy:<><path d="M12 3 19 6v5c0 4.6-2.8 7.8-7 10-4.2-2.2-7-5.4-7-10V6l7-3Z"/><rect x="9" y="10" width="6" height="5" rx="1"/><path d="M10.5 10V8.8a1.5 1.5 0 0 1 3 0V10"/></>,
    kvkk:<><path d="M12 3v18M5 6h14M7 6l-4 7h8L7 6Zm10 0-4 7h8l-4-7ZM6 20h12"/></>,
    consent:<><rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8 12 2.5 2.5L16 9"/></>,
    data:<><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>
  };
  return <span className="legal-item-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[kind]}</svg></span>
}

function RatingInput({label,value,onChange}:{label:string;value:number;onChange:(n:number)=>void}){
  return <div className="rating-row">
    <span>{label}</span>
    <div className="rating-stars">{[1,2,3,4,5].map(n=><button type="button" key={n} className={n<=value?"filled":""} onClick={()=>onChange(n)} aria-label={`${label}: ${n} yıldız`}>★</button>)}</div>
  </div>;
}

function ReviewModal({event,value,onChange,onCancel,onSubmit}:{event:string;value:{organization:number;guidance:number;safety:number;routeMatch:number;satisfaction:number;comment:string};onChange:(v:typeof value)=>void;onCancel:()=>void;onSubmit:()=>void}){
  return <div className="modal-back">
    <div className="modal review-modal" role="dialog" aria-modal="true" aria-labelledby="review-modal-title">
      <p className="eyebrow">ANONİM KULÜP DEĞERLENDİRMESİ</p>
      <h2 id="review-modal-title">{event}</h2>
      <p className="review-lead">Deneyimini 1–5 yıldız arasında değerlendir.</p>
      <div className="rating-list">
        <RatingInput label="Organizasyon ve bilgilendirme" value={value.organization} onChange={n=>onChange({...value,organization:n})}/>
        <RatingInput label="Rehber ve artçı yönetimi" value={value.guidance} onChange={n=>onChange({...value,guidance:n})}/>
        <RatingInput label="Güvenlik" value={value.safety} onChange={n=>onChange({...value,safety:n})}/>
        <RatingInput label="Parkurun açıklamaya uygunluğu" value={value.routeMatch} onChange={n=>onChange({...value,routeMatch:n})}/>
        <RatingInput label="Genel memnuniyet" value={value.satisfaction} onChange={n=>onChange({...value,satisfaction:n})}/>
      </div>
      <label className="review-comment">
        <strong>Görüş ve önerin</strong>
        <span>(isteğe bağlı)</span>
        <textarea rows={3} maxLength={400} value={value.comment} onChange={e=>onChange({...value,comment:e.target.value})} placeholder="Kulübe yardımcı olacak kısa bir görüş yazabilirsin..."/>
      </label>
      <button type="button" className="primary review-submit" onClick={onSubmit}>Değerlendirmeyi gönder</button>
      <button type="button" className="cancel review-cancel" onClick={onCancel}>Vazgeç</button>
    </div>
  </div>;
}

function ArchiveScoreIcon({name}:{name:string}){
  if(name==="organization")return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4M8.5 10h7M8.5 14h5"/></svg>;
  if(name==="guidance")return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.1 4.9-4.9 2.1 2.1-4.9 4.9-2.1Z"/></svg>;
  if(name==="safety")return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 7.6 7 9 4-1.4 7-4.5 7-9V6l-7-3Z"/><path d="m9 11.5 2.1 2.2 4-4.2"/></svg>;
  if(name==="routeMatch")return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M8.2 6h3.3a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h6.8"/></svg>;
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20s-7-4.3-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.7-7 10-7 10Z"/></svg>;
}

function ArchiveReviewSummary({reviews,totalParticipants,language="tr"}:{reviews:ClubReview[];totalParticipants?:number;language?:Language}){
  const en=language==="en";
  const labels:[keyof Pick<ClubReview,"organization"|"guidance"|"safety"|"routeMatch"|"satisfaction">,string][]=[["organization",en?"Organization and communication":"Organizasyon ve bilgilendirme"],["guidance",en?"Guide and sweep management":"Rehber ve artçı yönetimi"],["safety",en?"Safety":"Güvenlik"],["routeMatch",en?"Route accuracy":"Parkurun açıklamaya uygunluğu"],["satisfaction",en?"Overall satisfaction":"Genel memnuniyet"]];
  const participationText=totalParticipants?`${reviews.length} ${en?"votes":"kişi oy kullandı"} · ${totalParticipants} ${en?"participants":"katılımcı"}`:`${reviews.length} ${en?"votes":"kişi oy kullandı"}`;
  const overall=reviews.length?reviews.reduce((sum,review)=>sum+labels.reduce((score,[key])=>score+review[key],0)/labels.length,0)/reviews.length:0;
  const comments=reviews.filter(review=>review.comment&&review.comment.trim());
  const peopleIcon=<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 2.5-5 6-5s6 2 6 5"/><path d="M16 5.5a3 3 0 0 1 0 5.5M17 14c2.5.4 4 2.2 4 5"/></svg>;
  const shieldIcon=<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 7.6 7 9 4-1.4 7-4.5 7-9V6l-7-3Z"/><path d="m9 11.5 2.1 2.2 4-4.2"/></svg>;
  if(!reviews.length)return <section className="archive-review-summary empty">
    <div className="review-hero">
      <span className="review-participation-badge">{peopleIcon}{participationText}</span>
      <strong className="review-empty-title">{en?"No reviews yet":"Henüz değerlendirme yapılmadı"}</strong>
      <small className="review-anon-note">{shieldIcon}{en?"Anonymous reviews from approved participants will appear here.":"Onaylı katılımcıların anonim değerlendirmeleri burada görünecek."}</small>
    </div>
  </section>;
  return <section className="archive-review-summary">
    <div className="review-hero">
      <span className="review-participation-badge">{peopleIcon}{participationText}</span>
      <div className="review-overall"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m12 2.6 2.9 6 6.6.9-4.8 4.6 1.1 6.5L12 17.5 6.2 20.6l1.1-6.5L2.5 9.5l6.6-.9L12 2.6Z"/></svg><strong>{overall.toFixed(1)}</strong><span>/ 5.0</span></div>
      <small className="review-anon-note">{shieldIcon}{en?"Reviews are anonymous":"Değerlendirmeler anonimdir"}</small>
    </div>
    <div className="archive-review-scores">
      {labels.map(([key,label])=>{const average=reviews.reduce((sum,item)=>sum+item[key],0)/reviews.length;const percent=Math.max(0,Math.min(100,average/5*100));return <div key={key} className="archive-score-row">
        <span className="archive-score-icon"><ArchiveScoreIcon name={key}/></span>
        <span className="archive-score-label">{label}</span>
        <span className="archive-score-bar"><i><b style={{width:`${percent}%`}}/></i><span className="archive-score-scale">{["1","2","3","4","5"].map(value=><em key={value}>{value}</em>)}</span></span>
        <strong>{average.toFixed(1)}</strong>
      </div>})}
    </div>
    <div className="archive-review-comments">
      {comments.length?comments.map(review=><p key={review.id}>“{review.comment}” <small>{en?"Anonymous participant":"Anonim katılımcı"} · {review.createdAt}</small></p>):<p className="archive-review-empty-note"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4V5Z"/></svg>{en?"No written comment yet.":"Henüz yazılı yorum yok."}</p>}
    </div>
  </section>;
}
type PerformanceCriterion = "organization"|"guidance"|"safety"|"routeMatch"|"satisfaction";
function PerformanceCriterionIcon({kind}:{kind:PerformanceCriterion}){
  const icon=kind==="organization"?<><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/><path d="m9 15 2 2 4-4"/></>:kind==="guidance"?<><circle cx="12" cy="12" r="8"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/></>:kind==="safety"?<><path d="M12 3 5 6v6c0 4.2 2.8 7.5 7 9 4.2-1.5 7-4.8 7-9V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></>:kind==="routeMatch"?<><path d="M5 18c2.8 0 2.5-3 4-4.5 1.5-1.5 4-1 5.5-2.5 1.4-1.4 1-3.5 3.5-3.5"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="7" r="2"/></>:<><circle cx="12" cy="9" r="5"/><path d="m9 14-1 6 4-2 4 2-1-6"/></>;
  return <span className="performance-review-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icon}</svg></span>;
}

function ClubPerformance({reviews,language}:{reviews:ClubReview[];language:Language}){
  const en=language==="en";
  const criteria:{key:PerformanceCriterion;label:string}[]=[
    {key:"organization",label:en?"Organization and communication":"Organizasyon ve bilgilendirme"},
    {key:"guidance",label:en?"Guide and sweep management":"Rehber ve artçı yönetimi"},
    {key:"safety",label:en?"Safety":"Güvenlik"},
    {key:"routeMatch",label:en?"Route accuracy":"Parkurun açıklamaya uygunluğu"},
    {key:"satisfaction",label:en?"Overall satisfaction":"Genel memnuniyet"},
  ];
  const comments=reviews.filter(review=>review.comment&&review.comment.trim());
  const avatarCount=Math.min(4,reviews.length);
  const voteLabel=reviews.length===1?(en?"1 person voted":"1 kişi oy kullandı"):`${reviews.length} ${en?"people voted":"kişi oy kullandı"}`;
  return <section className="profile-panel performance-review-panel">
    <header className="performance-review-head"><svg className="performance-review-star" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="m12 2.8 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.4l-5.7 3 1.1-6.4-4.6-4.5 6.4-.9L12 2.8Z"/></svg><h2>{en?"Performance evaluation":"Performans değerlendirme"}</h2></header>
    <div className="performance-review-participation"><div><strong>{voteLabel}</strong><small><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>{en?"Reviews are anonymous":"Değerlendirmeler anonimdir"}</small></div>{avatarCount>0&&<div className="performance-review-voters" aria-hidden="true">{Array.from({length:avatarCount}).map((_,index)=><span key={index} className={`performance-review-avatar avatar-${index+1}`}><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="8" r="4"/><path d="M4 21c.8-5.2 3.8-8 8-8s7.2 2.8 8 8Z"/></svg></span>)}{<span className="performance-review-verified"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m7 12 3.2 3.2L17 8.5"/></svg></span>}</div>}</div>
    <div className="performance-review-rows">{criteria.map(({key,label})=>{const average=reviews.length?reviews.reduce((sum,review)=>sum+review[key],0)/reviews.length:0;return <div className="performance-review-row" key={key}><div className="performance-review-criterion"><PerformanceCriterionIcon kind={key}/><strong>{label}</strong></div><div className="performance-review-meter"><div className="performance-review-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={5} aria-valuenow={Number(average.toFixed(1))}><i style={{width:`${Math.max(0,Math.min(100,average/5*100))}%`}}/></div><div className="performance-review-scale" aria-hidden="true">{[1,2,3,4,5].map(step=><span key={step}>{step}</span>)}</div></div><div className="performance-review-score"><span><strong>{average.toFixed(1)}</strong><i aria-hidden="true">★</i></span><small>/5</small></div></div>})}</div>
    <div className={`performance-review-comments ${comments.length?"has-comments":"empty"}`}>{comments.length?comments.map(review=><p key={review.id}>“{review.comment}”<small>{en?"Anonymous participant":"Anonim katılımcı"} · {review.createdAt}</small></p>):<><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4V5Z"/></svg><span>{en?"No written reviews yet.":"Henüz yazılı yorum yok."}</span></>}</div>
  </section>;
}

function Modal({title,text,confirm,onCancel,onConfirm,danger,cancelLabel="Vazgeç, rota aktif kalsın",busy=false}:{title:string;text:string;confirm:string;onCancel:()=>void;onConfirm:()=>void;danger?:boolean;cancelLabel?:string;busy?:boolean}) { return <div className="modal-back"><div className="modal"><span className={`modal-icon ${danger?"danger":""}`}>{danger?"!":"⌖"}</span><h2>{title}</h2><p>{text}</p><button className={danger?"danger-btn":"primary"} onClick={onConfirm} disabled={busy}>{confirm}</button><button className="cancel" onClick={onCancel} disabled={busy}>{cancelLabel}</button></div></div> }


