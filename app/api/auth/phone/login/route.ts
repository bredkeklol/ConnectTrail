import { normalizeInternationalMobile } from "../../../../phone-verification";
import { allowRequestShared, clientIp } from "../../../../rate-limit";
import { PhoneLoginError, signInWithPhonePassword } from "../../../../supabase-admin";
import { jsonWithCookies, publicUserFromSupabaseUser, sessionCookieHeaders } from "../../../../auth-cookies";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number) => Response.json({ error }, { status, headers: noStore });

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as { phone?: unknown; password?: unknown };
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    const password = String(body.password || "");
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    if (!password) return jsonError("Şifrenizi girin.", 400);
    const ip = clientIp(request);
    const { env } = await import("cloudflare:workers");
    const db = env.DB;
    if (!(await allowRequestShared(db, `phone-login-ip:${ip}`, 30, 10 * 60_000)) || !(await allowRequestShared(db, `phone-login-account:${phone}`, 15, 10 * 60_000))) {
      return jsonError("Çok fazla giriş denemesi yapıldı. Lütfen bir süre sonra tekrar deneyin.", 429);
    }
    const session = await signInWithPhonePassword(phone, password);
    // Tokens stay in HttpOnly cookies and are never returned to browser JavaScript.
    return jsonWithCookies({ ok: true, user: publicUserFromSupabaseUser(session.user) }, 200, sessionCookieHeaders(session));
  } catch (error) {
    if (error instanceof PhoneLoginError) return jsonError(error.message, error.status);
    return jsonError("Giriş yapılamadı. Lütfen yeniden deneyin.", 502);
  }
}
