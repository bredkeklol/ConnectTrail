import { ensurePhoneTables } from "../../../../phone-store";
import { NetgsmConfigError, NetgsmSendError, sendNetgsmOtp } from "../../../../netgsm";
import { allowRequestShared, clientIp } from "../../../../rate-limit";
import { PhoneLoginError, findPhoneAccount, getSupabaseAdminKey } from "../../../../supabase-admin";
import {
  PHONE_CODE_TTL_MS,
  PHONE_RESEND_COOLDOWN_MS,
  generateOtpCode,
  hashOtpCode,
  normalizeInternationalMobile,
} from "../../../../phone-verification";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status, headers: noStore });
const genericSent = (phone: string) => Response.json({
  ok: true,
  phone,
  expiresInSeconds: Math.round(PHONE_CODE_TTL_MS / 1000),
  cooldownSeconds: Math.round(PHONE_RESEND_COOLDOWN_MS / 1000),
}, { headers: noStore });

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as { phone?: unknown };
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return jsonError("Telefonla giriş servisine şu anda ulaşılamıyor.", 503);
    const db = env.DB;
    await ensurePhoneTables(db);
    const ip = clientIp(request);
    if (!(await allowRequestShared(db, `phone-login-send-ip:${ip}`, 30, 60 * 60_000))) return jsonError("Çok fazla SMS isteği gönderildi. Lütfen bir süre sonra tekrar deneyin.", 429);
    const existing = await db.prepare("SELECT last_sent_at FROM phone_login_codes WHERE phone=?").bind(phone).first<{ last_sent_at: number }>();
    const now = Date.now();
    if (existing?.last_sent_at && now - existing.last_sent_at < PHONE_RESEND_COOLDOWN_MS) {
      const retryAfter = Math.ceil((PHONE_RESEND_COOLDOWN_MS - (now - existing.last_sent_at)) / 1000);
      return jsonError(`Yeni kod için ${retryAfter} saniye bekleyin.`, 429, { retryAfter });
    }
    const allowed = await allowRequestShared(db, `phone-login-send:${phone}`, 5, 60 * 60_000);
    if (!allowed) return jsonError("Çok fazla SMS isteği gönderildi. Lütfen bir süre sonra tekrar deneyin.", 429);
    await getSupabaseAdminKey();
    let account: { userId: string; email: string } | null = null;
    try {
      account = await findPhoneAccount(phone, db);
    } catch (error) {
      if (error instanceof PhoneLoginError && error.status === 404 && /kayıtlı bir hesap bulunamadı/.test(error.message)) account = null;
      else throw error;
    }
    if (!account) {
      // Unregistered numbers get the exact same public response and cooldown row
      // as registered numbers; no SMS is sent and no account existence leaks.
      await db.prepare(
        "INSERT INTO phone_login_codes (phone,user_id,email,code_salt,code_hash,expires_at,attempts,last_sent_at,updated_at) VALUES (?,'','',NULL,NULL,NULL,0,?,?) ON CONFLICT(phone) DO UPDATE SET user_id=excluded.user_id,email=excluded.email,code_salt=NULL,code_hash=NULL,expires_at=NULL,attempts=0,last_sent_at=excluded.last_sent_at,updated_at=excluded.updated_at WHERE phone_login_codes.last_sent_at<=?",
      ).bind(phone, now, now, now - PHONE_RESEND_COOLDOWN_MS).run();
      return genericSent(phone);
    }
    const code = generateOtpCode();
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    const salt = Array.from(saltBytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const codeHash = await hashOtpCode(code, salt);
    const expiresAt = now + PHONE_CODE_TTL_MS;
    const reserved = await db.prepare(
      "INSERT INTO phone_login_codes (phone,user_id,email,code_salt,code_hash,expires_at,attempts,last_sent_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?) ON CONFLICT(phone) DO UPDATE SET user_id=excluded.user_id,email=excluded.email,code_salt=excluded.code_salt,code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,last_sent_at=excluded.last_sent_at,updated_at=excluded.updated_at WHERE phone_login_codes.last_sent_at<=? RETURNING last_sent_at",
    ).bind(phone, account.userId, account.email, salt, codeHash, expiresAt, now, now, now - PHONE_RESEND_COOLDOWN_MS).first<{ last_sent_at: number }>();
    if (!reserved) {
      const current = await db.prepare("SELECT last_sent_at FROM phone_login_codes WHERE phone=?").bind(phone).first<{ last_sent_at: number }>();
      const retryAfter = current?.last_sent_at ? Math.max(1, Math.ceil((PHONE_RESEND_COOLDOWN_MS - (now - current.last_sent_at)) / 1000)) : 1;
      return jsonError(`Yeni kod için ${retryAfter} saniye bekleyin.`, 429, { retryAfter });
    }
    try {
      await sendNetgsmOtp(db, phone, `ConnectTrail giris kodunuz: ${code}. 5 dakika gecerlidir.`);
    } catch (error) {
      await db.prepare("UPDATE phone_login_codes SET last_sent_at=0,code_hash=NULL,code_salt=NULL,expires_at=NULL,updated_at=? WHERE phone=? AND code_hash=?").bind(Date.now(), phone, codeHash).run().catch(() => undefined);
      if (error instanceof NetgsmConfigError) return jsonError(error.message, 503);
      if (error instanceof NetgsmSendError) return jsonError(error.message, error.status);
      throw error;
    }
    return genericSent(phone);
  } catch (error) {
    if (error instanceof PhoneLoginError) return jsonError(error.message, error.status);
    return jsonError("Doğrulama kodu gönderilemedi. Lütfen tekrar deneyin.", 502);
  }
}
