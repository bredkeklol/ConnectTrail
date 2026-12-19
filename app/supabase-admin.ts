import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, normalizeSupabaseSession, type SupabaseSession } from "./supabase-auth";

export class PhoneLoginError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type AdminRuntimeEnv = {
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
};

async function runtime() {
  const { env } = await import("cloudflare:workers");
  return env as unknown as AdminRuntimeEnv;
}

export async function getSupabaseAdminKey(): Promise<string> {
  const env = await runtime();
  const key = [env.SUPABASE_SERVICE_ROLE_KEY, env.SUPABASE_SECRET_KEY]
    .find(value => typeof value === "string" && value.trim());
  if (!key) throw new PhoneLoginError("Telefon hesabı hizmeti yapılandırılmamış. Sunucuya SUPABASE_SERVICE_ROLE_KEY ekleyin.", 503);
  return key.trim();
}

function adminHeaders(key: string) {
  const headers: Record<string, string> = { apikey: key, "content-type": "application/json" };
  // New sb_secret_ keys are sent only in apikey; legacy service_role JWTs also need Bearer.
  if (!key.startsWith("sb_secret_")) headers.authorization = `Bearer ${key}`;
  return headers;
}

export function phoneAccountEmail(phone: string) {
  return `${phone.replace(/\D/g, "")}@phone.connecttrail.app`;
}

export async function signInWithPhonePassword(phone: string, password: string, request: typeof fetch = fetch): Promise<SupabaseSession> {
  let response: Response;
  try {
    response = await request(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ email: phoneAccountEmail(phone), password }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new PhoneLoginError("Supabase'e bağlanılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.", 502);
  }
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const raw = String(payload.msg || payload.message || payload.error_description || payload.error || "").toLowerCase();
    if (response.status === 400 || response.status === 401 || raw.includes("invalid login credentials")) throw new PhoneLoginError("Telefon numarası veya şifre hatalı.", 400);
    if (response.status === 429 || raw.includes("rate limit")) throw new PhoneLoginError("Giriş servisi kısa süreliğine meşgul. Lütfen bir dakika sonra yeniden deneyin.", 429);
    throw new PhoneLoginError("Giriş yapılamadı. Lütfen yeniden deneyin.", 502);
  }
  return normalizeSupabaseSession(payload as unknown as SupabaseSession);
}

export async function createPhoneAccount(input: { fullName: string; phone: string; password: string; accountType: "participant" | "club"; clubName?: string }, request: typeof fetch = fetch): Promise<SupabaseSession> {
  const email = phoneAccountEmail(input.phone);
  const adminKey = await getSupabaseAdminKey();
  let response: Response;
  try {
    response = await request(`${SUPABASE_URL}/auth/v1/admin/users`, {
      method: "POST",
      headers: adminHeaders(adminKey),
      body: JSON.stringify({
        email,
        password: input.password,
        email_confirm: true,
        user_metadata: {
          full_name: input.fullName.trim(),
          account_type: input.accountType,
          phone: input.phone,
          ...(input.accountType === "club" ? { club_name: input.clubName?.trim() || "" } : {}),
        },
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new PhoneLoginError("Hesap oluşturma servisine ulaşılamadı. Lütfen tekrar deneyin.", 502);
  }
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const raw = String(payload.msg || payload.message || payload.error_description || payload.error || "").toLowerCase();
    if (response.status === 409 || response.status === 422 || raw.includes("already") || raw.includes("registered")) throw new PhoneLoginError("Bu telefon numarasıyla zaten bir hesap var. Giriş yapmayı deneyin.", 409);
    if (response.status === 429 || raw.includes("rate limit")) throw new PhoneLoginError("Hesap oluşturma servisi kısa süreliğine meşgul. Lütfen biraz sonra tekrar deneyin.", 429);
    throw new PhoneLoginError("Hesap oluşturulamadı. Lütfen tekrar deneyin.", 502);
  }
  const user = payload.user && typeof payload.user === "object" ? payload.user as { id?: unknown } : payload;
  if (typeof user.id !== "string" || !user.id) throw new PhoneLoginError("Hesap oluşturulamadı. Lütfen tekrar deneyin.", 502);
  try {
    return await signInWithPhonePassword(input.phone, input.password, request);
  } catch (error) {
    if (error instanceof PhoneLoginError && error.status === 400) throw new PhoneLoginError("Hesap oluşturuldu ancak oturum açılamadı. Telefon numarası ve şifrenizle giriş yapmayı deneyin.", 502);
    throw error;
  }
}

export async function findPhoneAccount(phone: string, db: D1Database, request: typeof fetch = fetch): Promise<{ userId: string; email: string }> {
  let userId = "";
  const verified = await db.prepare("SELECT user_id FROM phone_verifications WHERE phone=? AND status='verified' ORDER BY verified_at DESC LIMIT 2").bind(phone).all<{ user_id: string }>();
  const verifiedIds = [...new Set((verified.results || []).map(row => row.user_id).filter(Boolean))];
  if (verifiedIds.length > 1) throw new PhoneLoginError("Bu telefon numarası birden fazla hesapla eşleşiyor. Lütfen destekle iletişime geçin.", 409);
  if (verifiedIds[0]) userId = verifiedIds[0];
  if (!userId) {
    const adminKey = await getSupabaseAdminKey();
    const national = phone.replace(/^\+90/, "");
    const matches = new Set<string>();
    for (const variant of new Set([phone, `0${national}`, `90${national}`, national])) {
      try {
        const response = await request(`${SUPABASE_URL}/rest/v1/profiles?select=id&phone=eq.${encodeURIComponent(variant)}&limit=5`, { headers: adminHeaders(adminKey), signal: AbortSignal.timeout(12000) });
        if (!response.ok) continue;
        const rows = await response.json().catch(() => []) as Array<{ id?: string }>;
        for (const row of rows) if (typeof row?.id === "string" && row.id) matches.add(row.id);
      } catch { /* Sonraki biçim denenir. */ }
    }
    if (matches.size > 1) throw new PhoneLoginError("Bu telefon numarası birden fazla hesapla eşleşiyor. Lütfen destekle iletişime geçin.", 409);
    userId = [...matches][0] || "";
  }
  if (!userId) throw new PhoneLoginError("Bu telefon numarasıyla kayıtlı bir hesap bulunamadı.", 404);
  const adminKey = await getSupabaseAdminKey();
  let response: Response;
  try {
    response = await request(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`, { headers: adminHeaders(adminKey), signal: AbortSignal.timeout(12000) });
  } catch {
    throw new PhoneLoginError("Supabase hesap servisine ulaşılamadı. Lütfen tekrar deneyin.", 502);
  }
  const payload = await response.json().catch(() => ({})) as { email?: string; user?: { email?: string } };
  const email = String(payload.user?.email || payload.email || "").trim();
  if (!response.ok || !email) throw new PhoneLoginError("Hesap bilgileri alınamadı. Lütfen tekrar deneyin.", 502);
  return { userId, email };
}

export async function createSupabaseSessionForEmail(email: string, redirectTo: string, request: typeof fetch = fetch): Promise<SupabaseSession> {
  const adminKey = await getSupabaseAdminKey();
  let linkResponse: Response;
  try {
    linkResponse = await request(`${SUPABASE_URL}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: adminHeaders(adminKey),
      body: JSON.stringify({ type: "magiclink", email, redirect_to: redirectTo }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new PhoneLoginError("Supabase kimlik servisine ulaşılamadı. Lütfen tekrar deneyin.", 502);
  }
  const linkPayload = await linkResponse.json().catch(() => ({})) as Record<string, unknown>;
  if (!linkResponse.ok) throw new PhoneLoginError("Giriş oturumu oluşturulamadı. Lütfen tekrar deneyin.", 502);
  const properties = linkPayload.properties && typeof linkPayload.properties === "object" ? linkPayload.properties as Record<string, unknown> : null;
  const tokenHash = String(properties?.hashed_token || linkPayload.hashed_token || "");
  if (!tokenHash) throw new PhoneLoginError("Giriş oturumu oluşturulamadı. Lütfen tekrar deneyin.", 502);
  let verifyResponse: Response;
  try {
    verifyResponse = await request(`${SUPABASE_URL}/auth/v1/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ type: "magiclink", token_hash: tokenHash }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new PhoneLoginError("Supabase kimlik servisine ulaşılamadı. Lütfen tekrar deneyin.", 502);
  }
  const session = await verifyResponse.json().catch(() => ({})) as Record<string, unknown>;
  if (!verifyResponse.ok || typeof session.access_token !== "string" || !session.access_token) throw new PhoneLoginError("Giriş oturumu oluşturulamadı. Lütfen tekrar deneyin.", 502);
  return normalizeSupabaseSession(session as unknown as SupabaseSession);
}
