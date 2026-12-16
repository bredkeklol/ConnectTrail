const fields=['name','managerName','description','phone','email','country','province','district','instagram','facebook'] as const;

export function mergeClubProfile<T extends object>(local:T,server:T):T{
  const previous=local as Record<string,unknown>;
  const incoming=server as Record<string,unknown>;
  const result:Record<string,unknown>={...previous,...incoming};
  const localTime=Date.parse(String(previous.updatedAt||''));
  const serverTime=Date.parse(String(incoming.updatedAt||''));
  const serverIsNewer=Number.isFinite(localTime)&&Number.isFinite(serverTime)&&serverTime>=localTime;
  if(!serverIsNewer){
    for(const field of fields){if(typeof previous[field]==='string'&&previous[field]&&(!incoming[field]||typeof incoming[field]!=='string'))result[field]=previous[field]}
    if(Number.isFinite(localTime))result.updatedAt=previous.updatedAt;
  }else if(incoming.phone!==previous.phone){
    result.phoneNational='';
  }
  return result as T;
}
