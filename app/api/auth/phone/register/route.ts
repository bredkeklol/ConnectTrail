import { ensurePhoneTables } from "../../../../phone-store";
import { PHONE_MAX_ATTEMPTS, constantTimeEqual, hashOtpCode, normalizeInternationalMobile } from "../../../../phone-verification";
import { PhoneLoginError, createPhoneAccount, getSupabaseAdminKey } from "../../../../supabase-admin";
import { jsonWithCookies, sessionCookieHeaders } from "../../../../auth-cookies";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status, headers: noStore });

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as { fullName?: unknown; phone?: unknown; password?: unknown; accountType?: unknown; clubName?: unknown; code?: unknown };
    const fullName = String(body.fullName || "").trim();
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    const password = String(body.password || "");
    const accountType = body.accountType === "club" ? "club" : "participant";
    const clubName = String(body.clubName || "").trim();
    const code = String(body.code || "").trim();
    if (fullName.length < 2) return jsonError("Ad soyad en az 2 karakter olmalı.", 400);
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    if (password.length < 8) return jsonError("Şifre en az 8 karakter olmalı.", 400);
    if (accountType === "club" && clubName.length < 2) return jsonError("Kulüp adı en az 2 karakter olmalı.", 400);
    if (!/^\d{6}$/.test(code)) return jsonError("6 haneli doğrulama kodunu girin.", 400);
    await getSupabaseAdminKey();
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return jsonError("Telefon doğrulama servisine şu anda ulaşılamıyor.", 503);
    const db = env.DB;
    await ensurePhoneTables(db);
    const row = await db.prepare("SELECT code_salt,code_hash,expires_at,attempts FROM phone_signup_codes WHERE phone=?").bind(phone).first<{ code_salt: string | null; code_hash: string | null; expires_at: number | null; attempts: number }>();
    if (!row?.code_salt || !row.code_hash || !row.expires_at) return jsonError("Önce doğrulama kodu isteyin.", 400);
    const now = Date.now();
    if (now > row.expires_at) return jsonError("Kodun süresi doldu. Yeni bir kod isteyin.", 400);
    if (row.attempts >= PHONE_MAX_ATTEMPTS) return jsonError("Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", 429);
    const other = await db.prepare("SELECT user_id FROM phone_verifications WHERE phone=? AND status='verified' LIMIT 1").bind(phone).first<{ user_id: string }>();
    if (other) return jsonError("Bu telefon numarasıyla zaten bir hesap var. Giriş yapmayı deneyin.", 409);
    const reserved = await db.prepare("UPDATE phone_signup_codes SET attempts=attempts+1, updated_at=? WHERE phone=? AND code_hash=? AND attempts<? RETURNING attempts").bind(now, phone, row.code_hash, PHONE_MAX_ATTEMPTS).first<{ attempts: number }>();
    if (!reserved) return jsonError("Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", 429);
    const submittedHash = await hashOtpCode(code, row.code_salt);
    if (!constantTimeEqual(submittedHash, row.code_hash)) {
      const remaining = Math.max(0, PHONE_MAX_ATTEMPTS - reserved.attempts);
      return jsonError(remaining ? `Kod hatalı. Kalan deneme hakkı: ${remaining}.` : "Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", remaining ? 400 : 429, { attemptsRemaining: remaining });
    }
    const consumed = await db.prepare("DELETE FROM phone_signup_codes WHERE phone=? AND code_hash=? RETURNING phone").bind(phone, row.code_hash).first<{ phone: string }>();
    if (!consumed) return jsonError("Önce doğrulama kodu isteyin.", 400);
    const session = await createPhoneAccount({ fullName, phone, password, accountType, clubName: accountType === "club" ? clubName : undefined });
    const userId = session.user?.id;
    if (!userId) throw new PhoneLoginError("Hesap oluşturuldu ancak hesap kimliği alınamadı. Lütfen giriş yapmayı deneyin.", 502);
    if (userId) {
      await db.prepare(
        "INSERT INTO phone_verifications (user_id,phone,status,code_salt,code_hash,expires_at,attempts,last_sent_at,verified_at,updated_at) VALUES (?,?,'verified',NULL,NULL,NULL,0,0,?,?) ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone,status='verified',code_salt=NULL,code_hash=NULL,expires_at=NULL,attempts=0,verified_at=excluded.verified_at,updated_at=excluded.updated_at",
      ).bind(userId, phone, now, now).run();
    }
    return jsonWithCookies({ ok: true, verified: true }, 200, sessionCookieHeaders(session));
  } catch (error) {
    if (error instanceof PhoneLoginError) return jsonError(error.message, error.status);
    return jsonError("Hesap oluşturulamadı. Lütfen tekrar deneyin.", 502);
  }
}
