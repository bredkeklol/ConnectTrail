import { getAuthenticatedIdentity, identityFailure, IdentityError } from "../../../server-identity";
import { ensurePhoneTables } from "../../../phone-store";
import { NetgsmConfigError, NetgsmSendError, sendNetgsmOtp } from "../../../netgsm";
import { allowRequestShared } from "../../../rate-limit";
import {
  PHONE_CODE_TTL_MS,
  PHONE_RESEND_COOLDOWN_MS,
  generateOtpCode,
  hashOtpCode,
  normalizeInternationalMobile,
} from "../../../phone-verification";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status, headers: noStore });

export async function POST(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    const body = await request.json().catch(() => ({})) as { phone?: unknown };
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return jsonError("Telefon doğrulama servisine şu anda ulaşılamıyor.", 503);
    const db = env.DB;
    await ensurePhoneTables(db);
    const existing = await db.prepare("SELECT phone,status,last_sent_at FROM phone_verifications WHERE user_id=?").bind(identity.id).first<{ phone: string; status: string; last_sent_at: number }>();
    if (existing?.status === "verified") return Response.json({ ok: true, verified: true, phone: existing.phone }, { headers: noStore });
    const now = Date.now();
    if (existing?.last_sent_at && now - existing.last_sent_at < PHONE_RESEND_COOLDOWN_MS) {
      const retryAfter = Math.ceil((PHONE_RESEND_COOLDOWN_MS - (now - existing.last_sent_at)) / 1000);
      return jsonError(`Yeni kod için ${retryAfter} saniye bekleyin.`, 429, { retryAfter });
    }
    if (!(await allowRequestShared(db, `phone-send:${identity.id}`, 5, 60 * 60_000))) return jsonError("Çok fazla SMS isteği gönderildi. Lütfen bir süre sonra tekrar deneyin.", 429);
    const code = generateOtpCode();
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    const salt = Array.from(saltBytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const codeHash = await hashOtpCode(code, salt);
    const expiresAt = now + PHONE_CODE_TTL_MS;
    await db.prepare(
      "INSERT INTO phone_verifications (user_id,phone,status,code_salt,code_hash,expires_at,attempts,last_sent_at,verified_at,updated_at) VALUES (?,?,'pending',?,?,?,0,?,NULL,?) ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone,status='pending',code_salt=excluded.code_salt,code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,last_sent_at=excluded.last_sent_at,verified_at=NULL,updated_at=excluded.updated_at",
    ).bind(identity.id, phone, salt, codeHash, expiresAt, now, now).run();
    try {
      await sendNetgsmOtp(db, phone, `ConnectTrail dogrulama kodunuz: ${code}. 5 dakika gecerlidir.`);
    } catch (error) {
      await db.prepare("UPDATE phone_verifications SET last_sent_at=0,code_hash=NULL,code_salt=NULL,expires_at=NULL,updated_at=? WHERE user_id=? AND code_hash=?").bind(Date.now(), identity.id, codeHash).run().catch(() => undefined);
      if (error instanceof NetgsmConfigError) return jsonError(error.message, 503);
      if (error instanceof NetgsmSendError) return jsonError(error.message, error.status);
      throw error;
    }
    return Response.json({ ok: true, phone, expiresInSeconds: Math.round(PHONE_CODE_TTL_MS / 1000), cooldownSeconds: Math.round(PHONE_RESEND_COOLDOWN_MS / 1000) }, { headers: noStore });
  } catch (error) {
    if (error instanceof IdentityError) return identityFailure(error);
    return jsonError("SMS gönderilemedi. Lütfen tekrar deneyin.", 502);
  }
}
