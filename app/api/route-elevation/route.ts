import {getIdentity,identityFailure} from "../../server-identity";
import {enrichTerrainElevation} from "../../terrain-elevation";
import {allowRequestShared} from "../../rate-limit";

export async function POST(request:Request){
  try{
    const identity=await getIdentity(request);
    const {env}=await import("cloudflare:workers");
    if(!(await allowRequestShared(env.DB,`route-elevation:${identity.id}`,120,60_000)))return Response.json({error:"Yükseklik istekleri çok sık. Lütfen kısa süre sonra yeniden deneyin"},{status:429,headers:{"cache-control":"no-store"}});
    const body=await request.json() as {points?:Array<{lat:number;lon:number}>};
    const points=body.points;
    if(!Array.isArray(points)||points.length<2||points.length>5000||points.some(point=>!Number.isFinite(point.lat)||!Number.isFinite(point.lon)||Math.abs(point.lat)>85||Math.abs(point.lon)>180))return Response.json({error:"Geçersiz rota noktaları"},{status:400});
    const token=(env as unknown as {MAPBOX_ACCESS_TOKEN?:string}).MAPBOX_ACCESS_TOKEN?.trim()||process.env.MAPBOX_ACCESS_TOKEN?.trim();
    const enriched=await enrichTerrainElevation(points,token,new URL(request.url).origin);
    if(enriched.some(point=>!Number.isFinite(point.ele)))return Response.json({error:"Yükseklik bilgisi alınamadı"},{status:503});
    return Response.json({elevations:enriched.map(point=>point.ele)},{headers:{"cache-control":"no-store"}});
  }catch(error){return identityFailure(error)}
}
