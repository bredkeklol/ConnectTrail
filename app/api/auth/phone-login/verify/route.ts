import { ensurePhoneTables } from "../../../../phone-store";
import { PhoneLoginError, createSupabaseSessionForEmail } from "../../../../supabase-admin";
import { jsonWithCookies, sessionCookieHeaders } from "../../../../auth-cookies";
import {
  PHONE_MAX_ATTEMPTS,
  constantTimeEqual,
  hashOtpCode,
  normalizeInternationalMobile,
} from "../../../../phone-verification";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status, headers: noStore });

type LoginCodeRow = {
  user_id: string;
  email: string;
  code_salt: string | null;
  code_hash: string | null;
  expires_at: number | null;
  attempts: number;
};

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as { phone?: unknown; code?: unknown };
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    const code = String(body.code || "").trim();
    if (!/^\d{6}$/.test(code)) return jsonError("6 haneli doğrulama kodunu girin.", 400);
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return jsonError("Telefonla giriş servisine şu anda ulaşılamıyor.", 503);
    const db = env.DB;
    await ensurePhoneTables(db);
    const row = await db.prepare("SELECT user_id,email,code_salt,code_hash,expires_at,attempts FROM phone_login_codes WHERE phone=?").bind(phone).first<LoginCodeRow>();
    if (!row) return jsonError("Önce doğrulama kodu isteyin.", 400);
    if (!row.code_salt || !row.code_hash || !row.expires_at) return jsonError("Önce doğrulama kodu isteyin.", 400);
    const now = Date.now();
    if (now > row.expires_at) return jsonError("Kodun süresi doldu. Yeni bir kod isteyin.", 400);
    if (row.attempts >= PHONE_MAX_ATTEMPTS) return jsonError("Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", 429);
    const other = await db.prepare("SELECT user_id FROM phone_verifications WHERE phone=? AND status='verified' AND user_id<>? LIMIT 1").bind(phone, row.user_id).first<{ user_id: string }>();
    if (other) return jsonError("Bu telefon numarası başka bir hesaba bağlı. Lütfen destekle iletişime geçin.", 409);
    const reserved = await db.prepare("UPDATE phone_login_codes SET attempts=attempts+1, updated_at=? WHERE phone=? AND code_hash=? AND attempts<? RETURNING attempts").bind(now, phone, row.code_hash, PHONE_MAX_ATTEMPTS).first<{ attempts: number }>();
    if (!reserved) return jsonError("Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", 429);
    const submittedHash = await hashOtpCode(code, row.code_salt);
    if (!constantTimeEqual(submittedHash, row.code_hash)) {
      const remaining = Math.max(0, PHONE_MAX_ATTEMPTS - reserved.attempts);
      return jsonError(remaining ? `Kod hatalı. Kalan deneme hakkı: ${remaining}.` : "Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", remaining ? 400 : 429, { attemptsRemaining: remaining });
    }
    const consumed = await db.prepare("DELETE FROM phone_login_codes WHERE phone=? AND code_hash=? RETURNING phone").bind(phone, row.code_hash).first<{ phone: string }>();
    if (!consumed) return jsonError("Önce doğrulama kodu isteyin.", 400);
    await db.prepare(
      "INSERT INTO phone_verifications (user_id,phone,status,code_salt,code_hash,expires_at,attempts,last_sent_at,verified_at,updated_at) VALUES (?,?,'verified',NULL,NULL,NULL,0,0,?,?) ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone,status='verified',code_salt=NULL,code_hash=NULL,expires_at=NULL,attempts=0,verified_at=excluded.verified_at,updated_at=excluded.updated_at",
    ).bind(row.user_id, phone, now, now).run();
    const redirectTo = `${new URL(request.url).origin}/`;
    const session = await createSupabaseSessionForEmail(row.email, redirectTo);
    return jsonWithCookies({ ok: true, verified: true, phone }, 200, sessionCookieHeaders(session));
  } catch (error) {
    if (error instanceof PhoneLoginError) return jsonError(error.message, error.status);
    return jsonError("Giriş yapılamadı. Lütfen tekrar deneyin.", 502);
  }
}
