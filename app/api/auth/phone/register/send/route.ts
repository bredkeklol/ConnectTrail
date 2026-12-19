import { ensurePhoneTables } from "../../../../../phone-store";
import { NetgsmConfigError, NetgsmSendError, sendNetgsmOtp } from "../../../../../netgsm";
import { allowRequest } from "../../../../../rate-limit";
import { PhoneLoginError, getSupabaseAdminKey } from "../../../../../supabase-admin";
import {
  PHONE_CODE_TTL_MS,
  PHONE_RESEND_COOLDOWN_MS,
  generateOtpCode,
  hashOtpCode,
  normalizeInternationalMobile,
} from "../../../../../phone-verification";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status, headers: noStore });

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as { phone?: unknown };
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    await getSupabaseAdminKey();
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return jsonError("Telefon doğrulama servisine şu anda ulaşılamıyor.", 503);
    const db = env.DB;
    await ensurePhoneTables(db);
    const clientIp = (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
    if (!allowRequest(`phone-signup-send-ip:${clientIp}`, 30, 60 * 60_000)) return jsonError("Çok fazla SMS isteği gönderildi. Lütfen bir süre sonra tekrar deneyin.", 429);
    const verified = await db.prepare("SELECT user_id FROM phone_verifications WHERE phone=? AND status='verified' LIMIT 1").bind(phone).first<{ user_id: string }>();
    if (verified?.user_id) return jsonError("Bu telefon numarasıyla zaten bir hesap var. Giriş yapmayı deneyin.", 409);
    const existing = await db.prepare("SELECT last_sent_at FROM phone_signup_codes WHERE phone=?").bind(phone).first<{ last_sent_at: number }>();
    const now = Date.now();
    if (existing?.last_sent_at && now - existing.last_sent_at < PHONE_RESEND_COOLDOWN_MS) {
      const retryAfter = Math.ceil((PHONE_RESEND_COOLDOWN_MS - (now - existing.last_sent_at)) / 1000);
      return jsonError(`Yeni kod için ${retryAfter} saniye bekleyin.`, 429, { retryAfter });
    }
    if (!allowRequest(`phone-signup-send:${phone}`, 5, 60 * 60_000)) return jsonError("Çok fazla SMS isteği gönderildi. Lütfen bir süre sonra tekrar deneyin.", 429);
    const code = generateOtpCode();
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    const salt = Array.from(saltBytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const codeHash = await hashOtpCode(code, salt);
    const expiresAt = now + PHONE_CODE_TTL_MS;
    const reserved = await db.prepare(
      "INSERT INTO phone_signup_codes (phone,code_salt,code_hash,expires_at,attempts,last_sent_at,updated_at) VALUES (?,?,?,?,0,?,?) ON CONFLICT(phone) DO UPDATE SET code_salt=excluded.code_salt,code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,last_sent_at=excluded.last_sent_at,updated_at=excluded.updated_at WHERE phone_signup_codes.last_sent_at<=? RETURNING last_sent_at",
    ).bind(phone, salt, codeHash, expiresAt, now, now, now - PHONE_RESEND_COOLDOWN_MS).first<{ last_sent_at: number }>();
    if (!reserved) {
      const current = await db.prepare("SELECT last_sent_at FROM phone_signup_codes WHERE phone=?").bind(phone).first<{ last_sent_at: number }>();
      const retryAfter = current?.last_sent_at ? Math.max(1, Math.ceil((PHONE_RESEND_COOLDOWN_MS - (now - current.last_sent_at)) / 1000)) : 1;
      return jsonError(`Yeni kod için ${retryAfter} saniye bekleyin.`, 429, { retryAfter });
    }
    try {
      await sendNetgsmOtp(db, phone, `ConnectTrail dogrulama kodunuz: ${code}. 5 dakika gecerlidir.`);
    } catch (error) {
      await db.prepare("UPDATE phone_signup_codes SET last_sent_at=0,code_hash=NULL,code_salt=NULL,expires_at=NULL,updated_at=? WHERE phone=? AND code_hash=?").bind(Date.now(), phone, codeHash).run().catch(() => undefined);
      if (error instanceof NetgsmConfigError) return jsonError(error.message, 503);
      if (error instanceof NetgsmSendError) return jsonError(error.message, error.status);
      throw error;
    }
    return Response.json({ ok: true, phone, expiresInSeconds: Math.round(PHONE_CODE_TTL_MS / 1000), cooldownSeconds: Math.round(PHONE_RESEND_COOLDOWN_MS / 1000) }, { headers: noStore });
  } catch (error) {
    if (error instanceof PhoneLoginError) return jsonError(error.message, error.status);
    return jsonError("Doğrulama kodu gönderilemedi. Lütfen tekrar deneyin.", 502);
  }
}
