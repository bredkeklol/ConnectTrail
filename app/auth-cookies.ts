import type { SupabaseSession } from "./supabase-auth";

export const ACCESS_COOKIE = "ct_session";
export const REFRESH_COOKIE = "ct_refresh";
const ACCESS_MAX_AGE_SECONDS = 3600;
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export type PublicUser = {
  id: string;
  email: string;
  user_metadata: {
    full_name?: string;
    account_type?: "participant" | "club";
    club_name?: string;
    gender?: "female" | "male" | "";
  };
};

export function publicUserFromSupabaseUser(user: SupabaseSession["user"]): PublicUser | null {
  if (!user?.id || !user.email) return null;
  const metadata = user.user_metadata || {};
  return {
    id: user.id,
    email: user.email,
    user_metadata: {
      ...(typeof metadata.full_name === "string" ? { full_name: metadata.full_name } : {}),
      account_type: metadata.account_type === "club" ? "club" : "participant",
      ...(typeof metadata.club_name === "string" ? { club_name: metadata.club_name } : {}),
      ...(metadata.gender === "female" || metadata.gender === "male" ? { gender: metadata.gender } : {}),
    },
  };
}

export function readCookie(request: Request, name: string): string {
  const header = request.headers.get("cookie") || "";
  const pattern = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = pattern.exec(header);
  if (!match) return "";
  try { return decodeURIComponent(match[1]); } catch { return ""; }
}

export function accessCookieHeader(accessToken: string, maxAge = ACCESS_MAX_AGE_SECONDS) {
  return `${ACCESS_COOKIE}=${encodeURIComponent(accessToken)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

export function refreshCookieHeader(refreshToken: string, maxAge = REFRESH_MAX_AGE_SECONDS) {
  return `${REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=${maxAge}`;
}

export function sessionCookieHeaders(session: { access_token?: string; refresh_token?: string; expires_in?: number }) {
  const headers: string[] = [];
  if (session.access_token) {
    const maxAge = typeof session.expires_in === "number" && session.expires_in > 0
      ? Math.min(ACCESS_MAX_AGE_SECONDS, Math.max(60, Math.round(session.expires_in)))
      : ACCESS_MAX_AGE_SECONDS;
    headers.push(accessCookieHeader(session.access_token, maxAge));
  }
  if (session.refresh_token) headers.push(refreshCookieHeader(session.refresh_token));
  return headers;
}

export function clearSessionCookieHeaders() {
  return [accessCookieHeader("", 0), refreshCookieHeader("", 0)];
}

export function jsonWithCookies(body: unknown, status: number, cookies: string[], extraHeaders: Record<string, string> = {}) {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store", ...extraHeaders });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
