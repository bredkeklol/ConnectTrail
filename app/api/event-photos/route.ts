import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {getClubAccess,clubAccessFailure,ClubAccessError,getClubDirectory} from "../../club-access-server";
import {canAccessEvent} from "../../event-access";
import {sniffImageType} from "../../club-data-security";
import {allowRequestShared} from "../../rate-limit";
const ALLOWED_TYPES: Record<string, true> = {"image/jpeg": true, "image/png": true, "image/webp": true};

async function getBucket() {
  const { env } = await import("cloudflare:workers");
  if (!env.BUCKET) throw new Error("R2 binding BUCKET is unavailable");
  return env.BUCKET;
}

function safeName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(-80) || "photo";
}

function imageHeaders(object: { writeHttpMetadata(headers: Headers): void }) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

export async function POST(request: Request) {
 try { const access=await getClubAccess(request);if(access.role!=='owner'&&access.role!=='assistant')throw new ClubAccessError('Etkinlik fotoğraflarını yalnızca kulüp yönetimi ekleyebilir.',403);
  if(!(await allowRequestShared(access.db,`event-photos-write:${access.userId}`,60,60_000)))throw new ClubAccessError('Çok fazla fotoğraf yükleme isteği yapıldı.',429);
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 12 * 1024 * 1024) return Response.json({ error: "Fotoğraf isteği boyut sınırını aşıyor" }, { status: 413 });
  const form = await request.formData();
  const file = form.get("file");
  const eventId = String(form.get("eventId") || "").replace(/[^0-9]/g, "");
  if (!(file instanceof File) || !eventId) return Response.json({ error: "Geçersiz istek" }, { status: 400 });
  if (!ALLOWED_TYPES[file.type] || file.size > 8 * 1024 * 1024) return Response.json({ error: "Geçersiz fotoğraf" }, { status: 415 });
  const { env } = await import("cloudflare:workers");
  if (!env.DB) throw new ClubAccessError("Etkinlik kaydına şu anda ulaşılamıyor.", 503);
  const event = await env.DB.prepare("SELECT 1 AS ok FROM shared_events WHERE id=? AND club_id=?").bind(Number(eventId), access.clubId).first<{ ok: number }>();
  if (!event) throw new ClubAccessError("Etkinlik bulunamadı.", 404);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = sniffImageType(bytes);
  if (!detected || !ALLOWED_TYPES[detected]) return Response.json({ error: "Geçersiz fotoğraf" }, { status: 415 });
  const id = crypto.randomUUID();
  const key = `clean-v539/${access.clubId}/${access.userId}/${eventId}/${id}-${safeName(file.name)}`;
  const bucket = await getBucket();
  await bucket.put(key, bytes, { httpMetadata: { contentType: detected, cacheControl: "private, no-store" }, customMetadata: { eventId, originalName: file.name.slice(0, 200) } });
  return Response.json({ id, key, url: `/api/event-photos?key=${encodeURIComponent(key)}`, name: file.name, caption: "", uploadedAt: new Date().toISOString() }, { status: 201 });
 }catch(error){return error instanceof ClubAccessError?clubAccessFailure(error):identityFailure(error)}
}

export async function GET(request: Request) {
 try { const user=await getIdentity(request);
  const key = new URL(request.url).searchParams.get("key") || "";
  const legacy=/^clean-v433\/([^/]+)\/(\d+)\//.exec(key);if(legacy){if(legacy[1]!==user.id)return new Response('Bulunamadı',{status:404});const bucket=await getBucket();const object=await bucket.get(key);if(!object)return new Response('Bulunamadı',{status:404});return new Response(object.body,{headers:imageHeaders(object)})}
  const match=/^clean-v539\/([^/]+)\/([^/]+)\/(\d+)\//.exec(key);if(!match)return new Response("Bulunamadı", { status: 404 });
  const [,clubId,,eventId]=match;const {env}=await import('cloudflare:workers');if(!env.DB)return new Response("Bulunamadı",{status:404});
  const event=await env.DB.prepare('SELECT payload_json FROM shared_events WHERE id=? AND club_id=?').bind(Number(eventId),clubId).first() as {payload_json:string}|null;
  if(!event)return new Response("Bulunamadı", { status: 404 });
  if(!(await canAccessEvent(env.DB,Number(eventId),user)))return new Response("Bulunamadı", { status: 404 });
  const bucket = await getBucket();
  const object = await bucket.get(key);
  if (!object) return new Response("Bulunamadı", { status: 404 });
  const headers = imageHeaders(object);
  headers.set("etag", object.httpEtag);
  return new Response(object.body, { headers });
 }catch(error){return identityFailure(error)}
}

export async function DELETE(request: Request) {
 try { const user=await getIdentity(request);
  const { key } = await request.json() as { key?: string };
  const legacy=key&&/^clean-v433\/([^/]+)\/(\d+)\//.exec(key);if(legacy){if(legacy[1]!==user.id)return Response.json({error:'Geçersiz anahtar'},{status:400});const bucket=await getBucket();await bucket.delete(key);return Response.json({ok:true})}
  const match=key&&/^clean-v539\/([^/]+)\/([^/]+)\/(\d+)\//.exec(key);if(!match)return Response.json({ error: "Geçersiz anahtar" }, { status: 400 });
  const [,clubId,ownerId]=match;if(ownerId!==user.id){const directory=await getClubDirectory(request);const member=directory.memberships.find(club=>club.id===clubId);if(member?.role!=='owner'&&member?.role!=='assistant')throw new IdentityError('Bu fotoğrafı silme yetkiniz yok.',403)}
  const bucket = await getBucket();
  await bucket.delete(key);
  return Response.json({ ok: true });
 }catch(error){return identityFailure(error)}
}
