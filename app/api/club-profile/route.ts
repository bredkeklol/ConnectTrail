import { getClubAccess, clubAccessFailure, ClubAccessError } from "../../club-access-server";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { clubProfiles } from "../../../db/schema";
import { allowRequestShared } from "../../rate-limit";

async function getDb() {
  const { env } = await import("cloudflare:workers");
  if (!env.DB) throw new Error("D1 binding DB is unavailable");
  return drizzle(env.DB);
}

export async function GET(request:Request) {
 try { const access=await getClubAccess(request);
  const db = await getDb();
  const [profile] = await db.select().from(clubProfiles).where(eq(clubProfiles.id, access.clubId)).limit(1);
  return Response.json(profile || null,{headers:{"cache-control":"no-store"}});
 }catch(error){return clubAccessFailure(error)}
}

export async function POST(request: Request) {
 try {
  const access = await getClubAccess(request);
  if(access.role !== "owner" && access.role !== "assistant") throw new ClubAccessError("Kulüp bilgilerini düzenleme yetkiniz yok.",403);
  if(!(await allowRequestShared(access.db,`club-profile-write:${access.userId}`,60,60_000)))throw new ClubAccessError("Çok fazla kulüp bilgisi güncelleme isteği yapıldı.",429);
  const contentLength=Number(request.headers.get("content-length")||0);
  if(contentLength>64*1024)throw new ClubAccessError("Kulüp bilgisi isteği boyut sınırını aşıyor.",413);
  const body = await request.json() as Record<string, unknown>;
  const text=(value:unknown,max:number)=>String(value||"").trim().slice(0,max);
  const name = text(body.name,120);
  if (!name) return Response.json({ error: "Kulüp adı zorunludur" }, { status: 400 });
  const profile = {
    id: access.clubId,
    name,
    managerName: text(body.managerName,120),
    description: text(body.description,2000),
    phone: text(body.phone,40),
    email: text(body.email,254),
    country: text(body.country,120),
    province: text(body.province,120),
    district: text(body.district,120),
    instagram: text(body.instagram,200),
    facebook: text(body.facebook,200),
    updatedAt: new Date().toISOString(),
  };
  const db = await getDb();
  await db.insert(clubProfiles).values(profile).onConflictDoUpdate({ target: clubProfiles.id, set: profile });
  await access.db.prepare('UPDATE clubs SET name=?,updated_at=? WHERE id=?').bind(name,profile.updatedAt,access.clubId).run();
  return Response.json(profile);
 } catch(error) { return clubAccessFailure(error); }
}
