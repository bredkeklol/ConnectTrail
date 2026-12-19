import { normalizeInternationalMobile } from "../../../../phone-verification";
import { allowRequest } from "../../../../rate-limit";
import { PhoneLoginError, signInWithPhonePassword } from "../../../../supabase-admin";

const noStore = { "cache-control": "no-store" };
const jsonError = (error: string, status: number) => Response.json({ error }, { status, headers: noStore });

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as { phone?: unknown; password?: unknown };
    const phone = normalizeInternationalMobile(String(body.phone || ""));
    const password = String(body.password || "");
    if (!phone) return jsonError("Telefon numarası geçerli bir ülke kodu ve numara içermelidir.", 400);
    if (!password) return jsonError("Şifrenizi girin.", 400);
    const ip = (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
    if (!allowRequest(`phone-login-ip:${ip}`, 30, 10 * 60_000) || !allowRequest(`phone-login-account:${phone}`, 15, 10 * 60_000)) {
      return jsonError("Çok fazla giriş denemesi yapıldı. Lütfen bir süre sonra tekrar deneyin.", 429);
    }
    const session = await signInWithPhonePassword(phone, password);
    return Response.json({ ok: true, session }, { headers: noStore });
  } catch (error) {
    if (error instanceof PhoneLoginError) return jsonError(error.message, error.status);
    return jsonError("Giriş yapılamadı. Lütfen yeniden deneyin.", 502);
  }
}
