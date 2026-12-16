import { getAuthenticatedIdentity, identityFailure } from "../../../server-identity";
import { ensurePhoneTables } from "../../../phone-store";

const noStore = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return Response.json({ verified: false, phone: null }, { headers: noStore });
    await ensurePhoneTables(env.DB);
    const row = await env.DB.prepare("SELECT phone,status FROM phone_verifications WHERE user_id=?").bind(identity.id).first<{ phone: string; status: string }>();
    const verified = row?.status === "verified";
    return Response.json({ verified, phone: verified ? row?.phone || null : null }, { headers: noStore });
  } catch (error) {
    return identityFailure(error);
  }
}
