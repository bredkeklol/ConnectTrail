const NETGSM_TOKEN_URL = "https://ext-api.netgsm.com.tr/auth/v3/token/refresh";
const NETGSM_OTP_URL = "https://ext-api.netgsm.com.tr/sms/v3/send/otp";
const NETGSM_SENDERS_URL = "https://ext-api.netgsm.com.tr/sms/v3/senders";

type NetgsmEnv = {
  DB?: D1Database;
  NETGSM_REFRESH_TOKEN?: string;
  NETGSM_SENDER?: string;
  NETGSM_X_CLIENT?: string;
};

type TokenRow = { access_token?: string | null; refresh_token?: string | null; expires_at: number };

export class NetgsmConfigError extends Error {}
export class NetgsmSendError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

async function runtime() {
  const { env } = await import("cloudflare:workers");
  return env as unknown as NetgsmEnv;
}

function userMessageForNetgsmError(status: number, code: string, message: string) {
  if (status === 422 && code === "REJECTED_HEADER") return "SMS gönderilemedi: Netgsm hesabında kayıtlı gönderici başlığı yok veya bu başlık hesaba kayıtlı değil.";
  if (status === 422 && code === "INSUFFICIENT_CREDIT") return "SMS gönderilemedi: Netgsm OTP bakiyesi veya paketi tükendi.";
  if (status === 403) return "SMS gönderilemedi: Netgsm hesabında OTP SMS yetkisi yok.";
  if (status === 429) return "SMS servisi şu anda yoğun. Lütfen biraz sonra tekrar deneyin.";
  if (status === 401) return "Netgsm API kimlik doğrulaması başarısız. API anahtarını kontrol edin.";
  if (status >= 500) return "Netgsm SMS servisine şu anda ulaşılamıyor. Lütfen tekrar deneyin.";
  return message ? `SMS gönderilemedi: ${message}` : "SMS gönderilemedi. Lütfen tekrar deneyin.";
}

let refreshInFlight: Promise<string> | null = null;

async function refreshNetgsmAccessToken(db: D1Database, existingRefreshToken: string | null | undefined, now: number, env: NetgsmEnv): Promise<string> {
  const refreshToken = existingRefreshToken?.trim() || env.NETGSM_REFRESH_TOKEN?.trim();
  if (!refreshToken) throw new NetgsmConfigError("Netgsm API anahtarı yapılandırılmamış (NETGSM_REFRESH_TOKEN).");
  const response = await fetch(NETGSM_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
    signal: AbortSignal.timeout(12000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || typeof payload.access_token !== "string" || !payload.access_token) {
    const message = typeof payload.message === "string" ? payload.message : typeof payload.error_description === "string" ? payload.error_description : "";
    if (response.status === 401 || response.status === 422 || message.includes("refresh_token")) {
      throw new NetgsmConfigError("Netgsm API anahtarı geçersiz veya süresi dolmuş. Portaldan yeni API anahtarı alın.");
    }
    throw new NetgsmConfigError(userMessageForNetgsmError(response.status, typeof payload.code === "string" ? payload.code : "", message));
  }
  const nextRefresh = typeof payload.refresh_token === "string" && payload.refresh_token ? payload.refresh_token : refreshToken;
  const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) ? payload.expires_in : 86_400;
  const expiresAt = now + Math.max(60, expiresIn) * 1000;
  await db.prepare(
    "INSERT INTO netgsm_tokens (id,access_token,refresh_token,expires_at,updated_at) VALUES ('default',?,?,?,?) ON CONFLICT(id) DO UPDATE SET access_token=excluded.access_token, refresh_token=excluded.refresh_token, expires_at=excluded.expires_at, updated_at=excluded.updated_at",
  ).bind(payload.access_token, nextRefresh, expiresAt, now).run();
  return payload.access_token;
}

export async function getNetgsmAccessToken(db: D1Database, forceRefresh = false): Promise<string> {
  const env = await runtime();
  const row = await db.prepare("SELECT access_token,refresh_token,expires_at FROM netgsm_tokens WHERE id='default'").bind().first<TokenRow>();
  const now = Date.now();
  if (!forceRefresh && row?.access_token && row.expires_at > now + 60_000) return row.access_token;
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = refreshNetgsmAccessToken(db, row?.refresh_token, now, env).finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

async function discoverNetgsmSender(token: string, env: NetgsmEnv): Promise<string> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (env.NETGSM_X_CLIENT?.trim()) headers["x-client"] = env.NETGSM_X_CLIENT.trim();
  const response = await fetch(NETGSM_SENDERS_URL, { headers, signal: AbortSignal.timeout(12000) });
  if (response.status === 401) throw new NetgsmSendError(userMessageForNetgsmError(401, "", ""), 502);
  if (!response.ok) throw new NetgsmSendError(userMessageForNetgsmError(response.status, "", ""), response.status === 429 ? 429 : 502);
  const payload = await response.json().catch(() => ({})) as { senders?: Array<{ name?: unknown; usable?: unknown }> };
  const senders = Array.isArray(payload.senders) ? payload.senders : [];
  const usable = senders.find(item => item && item.usable === true && typeof item.name === "string" && item.name.trim());
  if (usable && typeof usable.name === "string") return usable.name.trim();
  if (senders.length === 0) throw new NetgsmConfigError("Netgsm hesabında kayıtlı gönderici başlığı yok. Netgsm panelinden başlık ekleyin veya NETGSM_SENDER tanımlayın.");
  throw new NetgsmConfigError("Netgsm hesabındaki gönderici başlıkları kullanılamıyor. Başlık ayarlarını kontrol edin veya NETGSM_SENDER tanımlayın.");
}

export async function sendNetgsmOtp(db: D1Database, recipient: string, text: string): Promise<{ jobId: string }> {
  const env = await runtime();
  let sender = env.NETGSM_SENDER?.trim() || "";
  let lastError: NetgsmSendError | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await getNetgsmAccessToken(db, attempt > 0);
    if (!sender) {
      try {
        sender = await discoverNetgsmSender(token, env);
      } catch (error) {
        if (error instanceof NetgsmSendError && attempt === 0) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };
    if (env.NETGSM_X_CLIENT?.trim()) headers["x-client"] = env.NETGSM_X_CLIENT.trim();
    const response = await fetch(NETGSM_OTP_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ sender, text, recipient, appName: "ConnectTrail" }),
      signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.status === 401 && attempt === 0) {
      lastError = new NetgsmSendError(userMessageForNetgsmError(response.status, "", ""), 502);
      continue;
    }
    if (!response.ok) {
      const code = typeof payload.code === "string" ? payload.code : "";
      const message = typeof payload.message === "string" ? payload.message : "";
      throw new NetgsmSendError(userMessageForNetgsmError(response.status, code, message), response.status === 429 ? 429 : 502);
    }
    return { jobId: typeof payload.jobId === "string" ? payload.jobId : "" };
  }
  throw lastError ?? new NetgsmSendError("SMS gönderilemedi. Lütfen tekrar deneyin.");
}
