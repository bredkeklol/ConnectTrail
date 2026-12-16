import {getIdentity,identityFailure,IdentityError} from "../../server-identity";
import {getClubAccess,clubAccessFailure,ClubAccessError,getClubDirectory} from "../../club-access-server";
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

async function getBucket() {
  const { env } = await import("cloudflare:workers");
  if (!env.BUCKET) throw new Error("R2 binding BUCKET is unavailable");
  return env.BUCKET;
}

function safeName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(-80) || "photo";
}

export async function POST(request: Request) {
 try { const access=await getClubAccess(request);if(access.role!=='owner'&&access.role!=='assistant')throw new ClubAccessError('Etkinlik fotoğraflarını yalnızca kulüp yönetimi ekleyebilir.',403);
  const form = await request.formData();
  const file = form.get("file");
  const eventId = String(form.get("eventId") || "").replace(/[^0-9]/g, "");
  if (!(file instanceof File) || !eventId) return Response.json({ error: "Geçersiz istek" }, { status: 400 });
  if (!allowedTypes.has(file.type) || file.size > 8 * 1024 * 1024) return Response.json({ error: "Geçersiz fotoğraf" }, { status: 415 });
  const id = crypto.randomUUID();
  const key = `clean-v539/${access.clubId}/${access.userId}/${eventId}/${id}-${safeName(file.name)}`;
  const bucket = await getBucket();
  await bucket.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type, cacheControl: "private, no-store" }, customMetadata: { eventId, originalName: file.name } });
  return Response.json({ id, key, url: `/api/event-photos?key=${encodeURIComponent(key)}`, name: file.name, caption: "", uploadedAt: new Date().toISOString() }, { status: 201 });
 }catch(error){return error instanceof ClubAccessError?clubAccessFailure(error):identityFailure(error)}
}

export async function GET(request: Request) {
 try { const user=await getIdentity(request);
  const key = new URL(request.url).searchParams.get("key") || "";
  const legacy=/^clean-v433\/([^/]+)\/(\d+)\//.exec(key);if(legacy){if(legacy[1]!==user.id)return new Response('Bulunamadı',{status:404});const bucket=await getBucket();const object=await bucket.get(key);if(!object)return new Response('Bulunamadı',{status:404});const headers=new Headers();object.writeHttpMetadata(headers);headers.set('cache-control','private, no-store');return new Response(object.body,{headers})}
  const match=/^clean-v539\/([^/]+)\/([^/]+)\/(\d+)\//.exec(key);if(!match)return new Response("Bulunamadı", { status: 404 });
  const [,clubId,ownerId,eventId]=match;const {env}=await import('cloudflare:workers');if(!env.DB)return new Response("Bulunamadı",{status:404});
  const event=await env.DB.prepare('SELECT payload_json FROM shared_events WHERE id=? AND club_id=?').bind(Number(eventId),clubId).first() as {payload_json:string}|null;
  let published=false;if(event)try{const data=JSON.parse(event.payload_json) as {published?:boolean};published=data.published===true}catch{}
  let canRead=ownerId===user.id||published;
  if(!canRead){const directory=await getClubDirectory(request);canRead=directory.memberships.some(club=>club.id===clubId)}
  if(!canRead)return new Response("Bulunamadı", { status: 404 });
  const bucket = await getBucket();
  const object = await bucket.get(key);
  if (!object) return new Response("Bulunamadı", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control","private, no-store");
  return new Response(object.body, { headers });
 }catch(error){return identityFailure(error)}
}

export async function DELETE(request: Request) {
 try { const user=await getIdentity(request);
  const { key } = await request.json() as { key?: string };
  const legacy=key&&/^clean-v433\/([^/]+)\/(\d+)\//.exec(key);if(legacy){if(legacy[1]!==user.id)return Response.json({error:'Geçersiz anahtar'},{status:400});const bucket=await getBucket();await bucket.delete(key);return Response.json({ok:true})}
  const match=key&&/^clean-v539\/([^/]+)\/([^/]+)\/(\d+)\//.exec(key);if(!match)return Response.json({ error: "Geçersiz anahtar" }, { status: 400 });
  const [,clubId,ownerId,eventId]=match;if(ownerId!==user.id){const directory=await getClubDirectory(request);const member=directory.memberships.find(club=>club.id===clubId);if(member?.role!=='owner'&&member?.role!=='assistant')throw new IdentityError('Bu fotoğrafı silme yetkiniz yok.',403)}
  const bucket = await getBucket();
  await bucket.delete(key);
  return Response.json({ ok: true });
 }catch(error){return identityFailure(error)}
}
