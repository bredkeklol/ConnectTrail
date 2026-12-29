import {getIdentity,identityFailure} from "../../server-identity";
import {desc,eq,and,isNull,inArray} from "drizzle-orm";
import {drizzle} from "drizzle-orm/d1";
import {savedRoutes} from "../../../db/schema";
import {allowRequestShared} from "../../rate-limit";

async function getDb(){
  const {env}=await import("cloudflare:workers");
  if(!env.DB)throw new Error("D1 binding DB is unavailable");
  return drizzle(env.DB);
}

const jsonObject=(value:unknown)=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
const safeName=(value:unknown,fallback:string,max=120)=>typeof value==="string"?value.trim().slice(0,max)||fallback:fallback;
const finite=(value:unknown,fallback=0)=>typeof value==="number"&&Number.isFinite(value)?value:fallback;
const normalizeRoute=(route:typeof savedRoutes.$inferSelect)=>{
  let metadata:Record<string,unknown>={};
  try{metadata=jsonObject(JSON.parse(route.metadataJson||"{}"))}catch{}
  return {...metadata,...route,points:JSON.parse(route.pointsJson),elevationProfile:JSON.parse(route.elevationProfileJson),metadata,pointsJson:undefined,elevationProfileJson:undefined,metadataJson:undefined};
};

export async function GET(request:Request){
  try{
    const user=await getIdentity(request);
    const ownerId=`clean-v433:${user.id}`;
    const query=new URL(request.url).searchParams.get("q")?.trim().slice(0,100).toLocaleLowerCase("tr-TR")||"";
    const db=await getDb();
    const routes=await db.select().from(savedRoutes).where(eq(savedRoutes.clubId,ownerId)).orderBy(desc(savedRoutes.completedAt),desc(savedRoutes.createdAt));
    const filtered=query?routes.filter(route=>route.name.toLocaleLowerCase("tr-TR").includes(query)):routes;
    const {env}=await import("cloudflare:workers");
    if(!env.DB)throw new Error("D1 binding DB is unavailable");
    const responseRows=await env.DB.prepare("select event_id from event_responses where user_id=? and status='joining' and approved=1").bind(user.id).all<{event_id:number}>();
    const eventIds=(responseRows.results||[]).map(row=>Number(row.event_id)).filter(Number.isSafeInteger);
    const sharedKeys=eventIds.map(eventId=>`walk-report:${eventId}`);
    const shared=sharedKeys.length?await db.select().from(savedRoutes).where(and(inArray(savedRoutes.routeKey,sharedKeys),eq(savedRoutes.status,"completed"))):[];
    const ownKeys=new Set(filtered.map(route=>route.routeKey).filter(Boolean));
    const sharedReports=shared.filter(route=>route.clubId!==ownerId&&!ownKeys.has(route.routeKey)&&(!query||route.name.toLocaleLowerCase("tr-TR").includes(query))).map(route=>{
      const normalized=normalizeRoute(route);
      const metadata=jsonObject(normalized.metadata);
      return {...normalized,clubId:undefined,metadata:{clubName:safeName(metadata.clubName,"",120),sweepName:safeName(metadata.sweepName,"",120)},sharedReport:true,canDelete:false};
    });
    return Response.json([...filtered.map(normalizeRoute),...sharedReports].sort((a,b)=>String(b.completedAt).localeCompare(String(a.completedAt))),{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}

export async function POST(request:Request){
  try{
    const user=await getIdentity(request);
    const {env}=await import("cloudflare:workers");
    if(!(await allowRequestShared(env.DB,`routes-write:${user.id}`,300,60_000)))return Response.json({error:"Çok fazla rota işlemi yapıldı. Lütfen kısa süre sonra deneyin."},{status:429,headers:{"cache-control":"no-store"}});
    const ownerId=`clean-v433:${user.id}`;
    const body=jsonObject(await request.json());
    const now=new Date().toISOString();
    const routeKey=safeName(body.routeKey,crypto.randomUUID(),160);
    const points=Array.isArray(body.points)?body.points.filter((point):point is number[]=>Array.isArray(point)&&point.length>=2&&point.slice(0,2).every(value=>typeof value==="number"&&Number.isFinite(value))).map(point=>point.slice(0,3).map(Number)).slice(0,5000):[];
    const elevationProfile=Array.isArray(body.elevationProfile)?body.elevationProfile.filter(value=>typeof value==="number"&&Number.isFinite(value)).map(value=>Math.round(Number(value))).slice(0,5000):[];
    const metadataObject={...jsonObject(body.metadata)};
    for(const [key,value] of Object.entries(metadataObject))if(typeof value==="string"&&(value.length>20000||value.startsWith("data:image/")))delete metadataObject[key];
    const encodedMetadata=JSON.stringify(metadataObject);
    const metadata=encodedMetadata.length<=100000?encodedMetadata:"{}";
    const routeMode=body.routeMode==="planned"?"planned":"recorded";
    const status=["draft","saved","completed","suggested"].includes(String(body.status))?String(body.status):"completed";
    const activity=["walk","run","bike"].includes(String(body.activity))?String(body.activity):"walk";
    const values={
      clubId:ownerId,routeKey,name:safeName(body.name,"Yeni yürüyüş rotası"),
      completedAt:safeName(body.completedAt,now,64),createdAt:now,
      distanceKm:Math.max(0,finite(body.distanceKm)),durationSeconds:Math.max(0,Math.round(finite(body.durationSeconds))),
      movingDurationSeconds:Math.max(0,Math.round(finite(body.movingDurationSeconds))),elevationGainM:Math.max(0,Math.round(finite(body.elevationGainM))),
      minElevationM:Math.round(finite(body.minElevationM)),maxElevationM:Math.round(finite(body.maxElevationM)),
      averageSpeedKmh:Math.max(0,finite(body.averageSpeedKmh)),maxSpeedKmh:Math.max(0,finite(body.maxSpeedKmh)),
      routeType:body.routeType==="Gidiş-dönüş"?"Gidiş-dönüş":"Tek yön",activity,routeMode,status,
      startName:safeName(body.startName,"",120),endName:safeName(body.endName,"",120),notes:safeName(body.notes,"",2000),
      stepCount:Math.max(0,Math.round(finite(body.stepCount))),guideName:safeName(body.guideName,"",120),
      pointsJson:JSON.stringify(points),elevationProfileJson:JSON.stringify(elevationProfile),metadataJson:metadata,
    };
    const db=await getDb();
    const existing=await db.select({id:savedRoutes.id,status:savedRoutes.status}).from(savedRoutes).where(and(eq(savedRoutes.clubId,ownerId),eq(savedRoutes.routeKey,routeKey))).limit(1);
    if(existing[0]?.status==="deleted")return Response.json({deleted:true,error:"Bu rota arşivden silinmiş."},{status:410,headers:{"cache-control":"no-store"}});
    const updateValues={...values,createdAt:now};
    if(Object.keys(metadataObject).length===0)delete (updateValues as Partial<typeof updateValues>).metadataJson;
    const legacyMatches=await db.select().from(savedRoutes).where(and(eq(savedRoutes.clubId,ownerId),eq(savedRoutes.completedAt,values.completedAt),isNull(savedRoutes.routeKey))).limit(25);
    const legacy=legacyMatches.find(candidate=>candidate.pointsJson===values.pointsJson);
    const [route]=legacy
      ?await db.update(savedRoutes).set(updateValues).where(and(eq(savedRoutes.clubId,ownerId),eq(savedRoutes.id,legacy.id))).returning()
      :await db.insert(savedRoutes).values(values).onConflictDoUpdate({target:[savedRoutes.clubId,savedRoutes.routeKey],set:updateValues}).returning();
    return Response.json(normalizeRoute(route),{status:201,headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}

export async function DELETE(request:Request){
  try{
    const user=await getIdentity(request);
    const {env}=await import("cloudflare:workers");
    if(!(await allowRequestShared(env.DB,`routes-delete:${user.id}`,120,60_000)))return Response.json({error:"Çok fazla rota silme işlemi yapıldı. Lütfen kısa süre sonra deneyin."},{status:429,headers:{"cache-control":"no-store"}});
    const ownerId=`clean-v433:${user.id}`;
    const params=new URL(request.url).searchParams;
    const routeKey=params.get("routeKey");
    const id=Number(params.get("id"));
    if(!routeKey&&(!Number.isSafeInteger(id)||id<1))return Response.json({error:"Rota kimliği gerekli."},{status:400});
    const db=await getDb();
    const where=routeKey?and(eq(savedRoutes.clubId,ownerId),eq(savedRoutes.routeKey,routeKey)):and(eq(savedRoutes.clubId,ownerId),eq(savedRoutes.id,id));
    const deleted=await db.update(savedRoutes).set({status:"deleted"}).where(where!).returning({id:savedRoutes.id});
    return Response.json({deleted:deleted.length>0},{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}
