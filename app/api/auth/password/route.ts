import { getAuthenticatedIdentity, identityFailure, IdentityError } from '../../../server-identity';
import { supabaseUpdatePassword } from '../../../supabase-auth';

const noStore = { 'cache-control': 'no-store' };

export async function POST(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    const body = await request.json().catch(() => ({})) as { password?: unknown };
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8) return Response.json({ error: 'Yeni şifre en az 8 karakter olmalı.' }, { status: 400, headers: noStore });
    if (password.length > 200) return Response.json({ error: 'Yeni şifre çok uzun.' }, { status: 400, headers: noStore });
    try {
      await supabaseUpdatePassword(identity.authorization.slice(7), password);
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 400;
      const message = error instanceof Error ? error.message : 'Şifre değiştirilemedi.';
      return Response.json({ error: message }, { status: status === 429 ? 429 : status >= 500 ? 502 : 400, headers: noStore });
    }
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    if (error instanceof IdentityError) return identityFailure(error);
    return Response.json({ error: 'Şifre değiştirilemedi.' }, { status: 503, headers: noStore });
  }
}
