type LiveEventCandidate={id:number;published?:boolean;cancelledAt?:string;completedAt?:string;liveStartedAt?:string;leadGuide?:string;sweepGuide?:string;leadGuideUserId?:string;sweepGuideUserId?:string};
type AttendanceRow={eventId:number;status:string;approved?:boolean|number|string};
const normalizeName=(value:string)=>value.trim().toLocaleLowerCase("tr-TR");
export function findParticipantLiveEvent(events:LiveEventCandidate[],attendance:AttendanceRow[],participantName:string,participantUserId?:string){
  const name=normalizeName(participantName);
  return events.find(event=>{
    if(!event.published||event.cancelledAt||event.completedAt||!event.liveStartedAt)return false;
    const assignedGuide=Boolean((participantUserId&&(event.leadGuideUserId===participantUserId||event.sweepGuideUserId===participantUserId))||(name&&(normalizeName(event.leadGuide||"")===name||normalizeName(event.sweepGuide||"")===name)));
    const approvedParticipant=attendance.some(row=>Number(row.eventId)===event.id&&row.status==="joining"&&(row.approved===true||row.approved===1||row.approved==="1"));
    return assignedGuide||approvedParticipant;
  })||null;
}
