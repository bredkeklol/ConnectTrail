import { REFRESH_COOKIE, readCookie } from "./auth-cookies";
import {
  getAccountApprovalStatus,
  getAuthenticatedIdentity,
  getVerifiedPhoneFor,
  IdentityError,
  publicUserFromIdentity,
  type AuthenticatedIdentity,
} from "./server-identity";
import { isInvalidSessionError, supabaseRefreshSession } from "./supabase-auth";

export async function sessionState(identity: AuthenticatedIdentity) {
  const approvalStatus = await getAccountApprovalStatus(identity).catch(() => null);
  const phone = identity.phone || await getVerifiedPhoneFor(identity.id);
  return {
    ok: true as const,
    user: publicUserFromIdentity(identity),
    approvalStatus,
    phone: { verified: Boolean(phone), phone: phone || null },
  };
}

export async function refreshSessionFromCookie(request: Request) {
  const refreshToken = readCookie(request, REFRESH_COOKIE);
  if (!refreshToken) throw new IdentityError("Oturum bulunamadı. Lütfen yeniden giriş yapın.", 401);
  let session;
  try {
    session = await supabaseRefreshSession(refreshToken);
  } catch (error) {
    if (isInvalidSessionError(error)) throw new IdentityError("Oturum süreniz doldu. Lütfen yeniden giriş yapın.", 401);
    throw new IdentityError("Oturum servisine şu anda ulaşılamıyor. Lütfen kısa süre sonra deneyin.", 503);
  }
  if (!session.access_token) throw new IdentityError("Oturum yenilenemedi. Lütfen yeniden giriş yapın.", 401);
  const headers = new Headers();
  headers.set("authorization", `Bearer ${session.access_token}`);
  const identity = await getAuthenticatedIdentity(new Request(new URL("/api/auth/session", request.url), { headers }));
  const nextSession = {
    access_token: session.access_token,
    refresh_token: session.refresh_token || refreshToken,
    expires_in: session.expires_in,
  };
  return { session: nextSession, identity };
}
