export type EventGuideRecord={name?:string;pending?:boolean;invitationStatus?:string;clubMemberOnly?:boolean;guideEligible?:boolean;userId?:string};
export type EventGuideOption={name:string;member:boolean;userId?:string};

export function eventGuideDisplayName(value:string){
  const name=value.trim();
  if(!name.includes("@"))return name;
  const local=name.split("@")[0]||"";
  return local.split(/[._+-]+/).filter(Boolean).map(part=>part.charAt(0).toLocaleUpperCase("tr-TR")+part.slice(1)).join(" ")||"Kulüp üyesi";
}

export function buildEventGuideOptions(currentName:string,guides:EventGuideRecord[],members:EventGuideRecord[]):EventGuideOption[]{
  const options:EventGuideOption[]=[];
  const byName=new Map<string,number>();
  const add=(nameValue:string,member:boolean,userId?:string)=>{
    const name=eventGuideDisplayName(nameValue);if(!name)return;
    const key=name.toLocaleLowerCase("tr-TR");
    const existing=byName.get(key);
    if(existing===undefined){byName.set(key,options.length);options.push({name,member,...(userId?{userId}:{})})}
    else if(!member)options[existing]={name,member:false,...(userId?{userId}:{})};
    else if(userId&&!options[existing].userId)options[existing]={...options[existing],userId};
  };
  add(currentName,false);
  guides.filter(guide=>!guide.pending&&guide.invitationStatus!=="rejected"&&guide.guideEligible!==false).forEach(guide=>add(String(guide.name||""),false,guide.userId));
  members.filter(member=>!member.pending&&member.invitationStatus!=="rejected").forEach(member=>add(String(member.name||""),true,member.userId));
  return options;
}
