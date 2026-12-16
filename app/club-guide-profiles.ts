export type ClubPersonProfile = {
  name:string;
  phone?:string;
  email?:string;
  photo?:string;
  identity?:string;
  profileSynced?:boolean;
};

const normalizedEmail=(value:string|undefined)=>String(value||"").trim().toLowerCase();
const normalizedPhone=(value:string|undefined)=>String(value||"").replace(/\D/g,"");

function sameClubPerson(a:ClubPersonProfile,b:ClubPersonProfile){
  const email=normalizedEmail(a.email);
  if(email&&email===normalizedEmail(b.email))return true;
  const phone=normalizedPhone(a.phone);
  return Boolean(phone&&phone===normalizedPhone(b.phone));
}

export function mergeClubGuideProfiles<G extends ClubPersonProfile,M extends ClubPersonProfile>(guides:G[],members:M[]):Array<G|M>{
  const mergedGuides=guides.map(guide=>{
    const member=members.find(candidate=>sameClubPerson(guide,candidate));
    return {
      ...member,
      ...guide,
      identity:guide.profileSynced?guide.identity:(guide.identity||member?.identity||""),
      // A member profile is the source of truth for a participant's latest photo.
      photo:member?.photo||guide.photo||"",
    } as G;
  });
  const memberOnly=members.filter(member=>!guides.some(guide=>sameClubPerson(guide,member)));
  return [...mergedGuides,...memberOnly];
}
