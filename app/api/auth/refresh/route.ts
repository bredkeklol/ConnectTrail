import { clearSessionCookieHeaders, jsonWithCookies, sessionCookieHeaders } from '../../../auth-cookies';
import { refreshSessionFromCookie, sessionState } from '../../../auth-session-server';
import { identityFailure, IdentityError } from '../../../server-identity';

export async function POST(request: Request) {
  try {
    const refreshed = await refreshSessionFromCookie(request);
    return jsonWithCookies(await sessionState(refreshed.identity), 200, sessionCookieHeaders(refreshed.session));
  } catch (error) {
    if (error instanceof IdentityError && error.status === 401) {
      return jsonWithCookies({ error: error.message }, 401, clearSessionCookieHeaders());
    }
    return identityFailure(error);
  }
}
