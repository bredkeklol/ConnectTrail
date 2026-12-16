export type GuideAssignmentEvent={leadGuide:string;sweepGuide?:string;leadGuideUserId?:string;sweepGuideUserId?:string};
export type GuideParticipantResponse={name:string;userId?:string;status:string;approved?:boolean;absent?:boolean};

export function normalizeGuideName(name:string){return name.trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR")}

export function eventStaffRole(event:GuideAssignmentEvent,name:string,userId?:string):"Ana Rehber"|"Artçı Rehber"|null{
  if(userId&&event.leadGuideUserId===userId)return "Ana Rehber";
  if(userId&&event.sweepGuideUserId===userId)return "Artçı Rehber";
  if(!name)return null;
  if(normalizeGuideName(event.leadGuide||"")===normalizeGuideName(name))return "Ana Rehber";
  if(normalizeGuideName(event.sweepGuide||"")===normalizeGuideName(name))return "Artçı Rehber";
  return null;
}

export function isAssignedLeadGuide(event:Pick<GuideAssignmentEvent,"leadGuide"|"leadGuideUserId">,name:string,userId?:string){
  return eventStaffRole({...event,sweepGuide:""},name,userId)==="Ana Rehber";
}

export function eventParticipantResponses(event:GuideAssignmentEvent&{responses:GuideParticipantResponse[]}){
  const participants=new Map<string,GuideParticipantResponse>();
  for(const response of event.responses){
    if(eventStaffRole(event,response.name,response.userId))continue;
    const identity=response.userId?`user:${response.userId}`:`name:${normalizeGuideName(response.name)}`;
    const existing=participants.get(identity);
    if(!existing||Number(Boolean(response.approved))>Number(Boolean(existing.approved))||response.status==="joining"&&existing.status!=="joining")participants.set(identity,response);
  }
  return [...participants.values()];
}

export function attendanceCheckParticipants(event:GuideAssignmentEvent&{responses:GuideParticipantResponse[]}){
  return eventParticipantResponses(event).filter(response=>response.status==="joining"&&Boolean(response.approved));
}
