import { getClubAccess, clubAccessFailure, ClubAccessError } from "../../club-access-server";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { clubProfiles } from "../../../db/schema";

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
  const body = await request.json() as Record<string, unknown>;
  const name = String(body.name || "").trim();
  if (!name) return Response.json({ error: "Kulüp adı zorunludur" }, { status: 400 });
  const profile = {
    id: access.clubId,
    name,
    managerName: String(body.managerName || "").trim().slice(0,120),
    description: String(body.description || ""),
    phone: String(body.phone || ""),
    email: String(body.email || ""),
    country: String(body.country || ""),
    province: String(body.province || ""),
    district: String(body.district || ""),
    instagram: String(body.instagram || ""),
    facebook: String(body.facebook || ""),
    updatedAt: new Date().toISOString(),
  };
  const db = await getDb();
  await db.insert(clubProfiles).values(profile).onConflictDoUpdate({ target: clubProfiles.id, set: profile });
  await access.db.prepare('UPDATE clubs SET name=?,updated_at=? WHERE id=?').bind(name,profile.updatedAt,access.clubId).run();
  return Response.json(profile);
 } catch(error) { return clubAccessFailure(error); }
}
