import { getAuthenticatedIdentity, identityFailure, IdentityError } from "../../../server-identity";
import { ensurePhoneTables } from "../../../phone-store";
import {
  PHONE_MAX_ATTEMPTS,
  constantTimeEqual,
  hashOtpCode,
} from "../../../phone-verification";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status, headers: noStore });

type VerificationRow = {
  phone: string;
  status: string;
  code_salt: string | null;
  code_hash: string | null;
  expires_at: number | null;
  attempts: number;
};

export async function POST(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    const body = await request.json().catch(() => ({})) as { code?: unknown };
    const code = String(body.code || "").trim();
    if (!/^\d{6}$/.test(code)) return jsonError("6 haneli doğrulama kodunu girin.", 400);
    const { env } = await import("cloudflare:workers");
    if (!env.DB) return jsonError("Telefon doğrulama servisine şu anda ulaşılamıyor.", 503);
    const db = env.DB;
    await ensurePhoneTables(db);
    const row = await db.prepare(
      "SELECT phone,status,code_salt,code_hash,expires_at,attempts FROM phone_verifications WHERE user_id=?",
    ).bind(identity.id).first<VerificationRow>();
    if (!row) return jsonError("Önce doğrulama kodu isteyin.", 400);
    if (row.status === "verified") return Response.json({ ok: true, verified: true, phone: row.phone }, { headers: noStore });
    if (!row.code_salt || !row.code_hash || !row.expires_at) return jsonError("Önce doğrulama kodu isteyin.", 400);
    const now = Date.now();
    if (now > row.expires_at) return jsonError("Kodun süresi doldu. Yeni bir kod isteyin.", 400);
    if (row.attempts >= PHONE_MAX_ATTEMPTS) return jsonError("Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", 429);
    const submittedHash = await hashOtpCode(code, row.code_salt);
    if (!constantTimeEqual(submittedHash, row.code_hash)) {
      const nextAttempts = row.attempts + 1;
      await db.prepare("UPDATE phone_verifications SET attempts=?,updated_at=? WHERE user_id=?").bind(nextAttempts, now, identity.id).run();
      const remaining = Math.max(0, PHONE_MAX_ATTEMPTS - nextAttempts);
      return jsonError(remaining ? `Kod hatalı. Kalan deneme hakkı: ${remaining}.` : "Çok fazla hatalı deneme yapıldı. Yeni bir kod isteyin.", remaining ? 400 : 429, { attemptsRemaining: remaining });
    }
    await db.prepare(
      "UPDATE phone_verifications SET status='verified',verified_at=?,code_salt=NULL,code_hash=NULL,expires_at=NULL,attempts=0,updated_at=? WHERE user_id=?",
    ).bind(now, now, identity.id).run();
    return Response.json({ ok: true, verified: true, phone: row.phone }, { headers: noStore });
  } catch (error) {
    if (error instanceof IdentityError) return identityFailure(error);
    return jsonError("Telefon doğrulaması şu anda tamamlanamadı. Lütfen tekrar deneyin.", 502);
  }
}
