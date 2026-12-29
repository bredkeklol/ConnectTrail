import { jsonWithCookies } from '../../../auth-cookies';
import { getAuthenticatedIdentity, identityFailure, IdentityError, publicUserFromIdentity } from '../../../server-identity';
import { supabaseCompleteOnboarding, supabaseLoadUser } from '../../../supabase-auth';

export async function POST(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    const token = identity.authorization.slice(7);
    const loaded = await supabaseLoadUser({ access_token: token });
    const accountType = await supabaseCompleteOnboarding({ access_token: token, user: loaded.user });
    return Response.json({ ok: true, accountType, user: publicUserFromIdentity(identity) }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof IdentityError) return identityFailure(error);
    return jsonWithCookies(
      { error: error instanceof Error ? error.message : 'Hesap kurulumu tamamlanamadı.' },
      502,
      [],
    );
  }
}
