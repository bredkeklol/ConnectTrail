import {
  REFRESH_COOKIE,
  clearSessionCookieHeaders,
  jsonWithCookies,
  readCookie,
  sessionCookieHeaders,
} from '../../../auth-cookies';
import { refreshSessionFromCookie, sessionState } from '../../../auth-session-server';
import {
  getAuthenticatedIdentity,
  identityFailure,
  IdentityError,
} from '../../../server-identity';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, supabaseRefreshSession } from '../../../supabase-auth';

async function revokeAccessToken(request: Request) {
  let authorization = request.headers.get('authorization') || '';
  if (!authorization) {
    const cookieToken = readCookie(request, 'ct_session');
    if (cookieToken) authorization = `Bearer ${cookieToken}`;
  }
  if (!authorization.startsWith('Bearer ')) return;
  try {
    await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, authorization },
    });
  } catch { /* yerel oturum her durumda kapatılır */ }
}

export async function GET(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    return Response.json(await sessionState(identity), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return identityFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get('authorization') || '';
    if (authHeader.startsWith('Bearer ')) {
      const body = await request.json().catch(() => ({})) as { refresh_token?: unknown };
      const bodyRefresh = typeof body.refresh_token === 'string' ? body.refresh_token : '';
      let identity;
      try {
        identity = await getAuthenticatedIdentity(request);
      } catch (error) {
        // Legacy localStorage migration can carry an expired access token plus a
        // still-valid refresh token; exchange the refresh token instead of failing.
        if (!(error instanceof IdentityError) || !bodyRefresh) throw error;
        const refreshed = await supabaseRefreshSession(bodyRefresh).catch(() => null);
        if (!refreshed?.access_token) throw error;
        const headers = new Headers();
        headers.set('authorization', `Bearer ${refreshed.access_token}`);
        identity = await getAuthenticatedIdentity(new Request(new URL('/api/auth/session', request.url), { headers }));
        const refreshToken = refreshed.refresh_token || bodyRefresh;
        return jsonWithCookies(
          await sessionState(identity),
          200,
          sessionCookieHeaders({ access_token: refreshed.access_token, refresh_token: refreshToken, expires_in: refreshed.expires_in }),
        );
      }
      const refreshToken = bodyRefresh || readCookie(request, REFRESH_COOKIE) || undefined;
      const cookies = sessionCookieHeaders({ access_token: identity.authorization.slice(7), refresh_token: refreshToken });
      return jsonWithCookies(await sessionState(identity), 200, cookies);
    }
    try {
      const identity = await getAuthenticatedIdentity(request);
      const refreshToken = readCookie(request, REFRESH_COOKIE) || undefined;
      const cookies = sessionCookieHeaders({ access_token: identity.authorization.slice(7), refresh_token: refreshToken });
      return jsonWithCookies(await sessionState(identity), 200, cookies);
    } catch (error) {
      if (!(error instanceof IdentityError)) throw error;
      if (!readCookie(request, REFRESH_COOKIE)) throw error;
      const refreshed = await refreshSessionFromCookie(request);
      return jsonWithCookies(await sessionState(refreshed.identity), 200, sessionCookieHeaders(refreshed.session));
    }
  } catch (error) {
    return identityFailure(error);
  }
}

export async function DELETE(request: Request) {
  await revokeAccessToken(request);
  return jsonWithCookies({ ok: true }, 200, clearSessionCookieHeaders());
}
