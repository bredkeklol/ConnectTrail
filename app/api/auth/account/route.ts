import { clearSessionCookieHeaders, jsonWithCookies } from "../../../auth-cookies";
import {
  getAuthenticatedIdentity,
  getVerifiedPhoneFor,
  identityFailure,
  IdentityError,
  invalidateAuthenticatedIdentityCache,
} from "../../../server-identity";
import { deleteSupabaseAccount, getSupabaseAdminKey, PhoneLoginError, verifySupabasePassword } from "../../../supabase-admin";
import { allowRequestShared } from "../../../rate-limit";

class AccountDeletionError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const noStore = { "cache-control": "no-store" };

function parseObject(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* bozuk kayıt */ }
  return null;
}

const digitsOnly = (value: string) => value.replace(/\D/g, "");
const sqlPlaceholders = (values: unknown[]) => values.map(() => "?").join(",");

async function listR2Keys(bucket: R2Bucket, prefix: string) {
  if (typeof bucket.list !== "function") return [] as string[];
  const keys: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page += 1) {
    const result = await bucket.list({ prefix, cursor, limit: 1000 });
    for (const object of result.objects || []) if (object?.key) keys.push(object.key);
    if (!result.truncated || !result.cursor) break;
    cursor = result.cursor;
  }
  return keys;
}

export async function DELETE(request: Request) {
  try {
    const identity = await getAuthenticatedIdentity(request);
    const { env } = await import("cloudflare:workers");
    const db = env.DB;
    const bucket = env.BUCKET;
    if (!db || !bucket) throw new AccountDeletionError("Hesap silme hizmeti şu anda kullanılamıyor.", 503);
    try {
      await getSupabaseAdminKey();
    } catch (error) {
      if (error instanceof PhoneLoginError) throw new AccountDeletionError(error.message, error.status);
      throw error;
    }

    const userId = identity.id;
    const email = identity.email.trim().toLowerCase();
    const body = await request.json().catch(() => ({})) as { password?: unknown };
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || password.length > 200) throw new AccountDeletionError("Hesabınızı silmek için şifrenizi girin.", 400);
    if (!(await allowRequestShared(db, `account-delete-auth:${userId}`, 10, 15 * 60_000))) {
      throw new AccountDeletionError("Çok fazla hatalı şifre denemesi. Lütfen bir süre sonra tekrar deneyin.", 429);
    }
    try {
      if (!(await verifySupabasePassword(email, password))) {
        throw new AccountDeletionError("Şifre hatalı. Hesabınız silinmedi.", 403);
      }
    } catch (error) {
      if (error instanceof PhoneLoginError) throw new AccountDeletionError(error.message, error.status);
      throw error;
    }
    const phone = (await getVerifiedPhoneFor(userId)) || identity.phone || "";
    const phoneDigits = digitsOnly(phone);

    const ownedRows = await db.prepare(
      "SELECT id AS id FROM clubs WHERE created_by=? UNION SELECT club_id AS id FROM club_memberships WHERE status='active' AND role='owner' AND (user_id=? OR lower(email)=?)",
    ).bind(userId, userId, email).all<{ id: string }>();
    const ownedClubIds = [...new Set((ownedRows.results || []).map(row => row.id).filter(Boolean))];
    for (const clubId of ownedClubIds) {
      const other = await db.prepare(
        "SELECT COUNT(*) AS count FROM club_memberships WHERE club_id=? AND status='active' AND NOT (user_id=? OR lower(email)=?)",
      ).bind(clubId, userId, email).first<{ count: number }>();
      if (Number(other?.count || 0) > 0) {
        throw new AccountDeletionError("Sahibi olduğunuz kulüpte başka aktif üyeler var. Hesabınızı silmeden önce kulüp sahipliğini devredin veya diğer üyeleri çıkarın.", 409);
      }
    }
    const ownedPh = sqlPlaceholders(ownedClubIds);

    const keys = new Set<string>();
    const knownNames = new Set<string>();
    if (identity.fullName.trim()) knownNames.add(identity.fullName.trim().toLocaleLowerCase("tr-TR"));
    keys.add(`clean-v535/member-profile/${userId}/avatar`);
    keys.add(`live-avatars/${userId}.jpg`);

    const rememberName = (payload: Record<string, unknown>) => {
      if (typeof payload.name === "string" && payload.name.trim()) knownNames.add(payload.name.trim().toLocaleLowerCase("tr-TR"));
    };
    const collectRecordPhoto = (payload: Record<string, unknown>) => {
      if (typeof payload.photoKey === "string" && payload.photoKey && !payload.photoKey.startsWith("clean-v535/member-profile/")) {
        keys.add(payload.photoKey);
      }
    };

    if (ownedClubIds.length) {
      const rows = await db.prepare(`SELECT payload_json FROM club_records_clean_v535 WHERE club_id IN (${ownedPh}) AND kind IN ('guide','member_profile')`).bind(...ownedClubIds).all<{ payload_json: string }>();
      for (const row of rows.results || []) {
        const payload = parseObject(row.payload_json);
        if (!payload) continue;
        collectRecordPhoto(payload);
        rememberName(payload);
      }
    }

    const phoneMatch = phoneDigits
      ? " OR (REPLACE(COALESCE(target_phone,''),'+','')=? OR REPLACE(COALESCE(json_extract(payload_json,'$.phone'),''),'+','')=?)"
      : "";
    const personalWhere = `(target_user_id=? OR lower(COALESCE(json_extract(payload_json,'$.email'),''))=?${phoneMatch})`;
    const personalParams: unknown[] = phoneDigits ? [userId, email, phoneDigits, phoneDigits] : [userId, email];
    const personalRecords = await db.prepare(`SELECT payload_json FROM club_records_clean_v535 WHERE ${personalWhere}`).bind(...personalParams).all<{ payload_json: string }>();
    for (const row of personalRecords.results || []) {
      const payload = parseObject(row.payload_json);
      if (!payload) continue;
      collectRecordPhoto(payload);
      rememberName(payload);
    }

    const liveAvatarRows = ownedClubIds.length
      ? await db.prepare(`SELECT avatar_key FROM live_walkers WHERE user_id=? OR event_id IN (SELECT id FROM shared_events WHERE club_id IN (${ownedPh}))`).bind(userId, ...ownedClubIds).all<{ avatar_key: string | null }>()
      : await db.prepare("SELECT avatar_key FROM live_walkers WHERE user_id=?").bind(userId).all<{ avatar_key: string | null }>();
    for (const row of liveAvatarRows.results || []) if (row.avatar_key) keys.add(row.avatar_key);

    const routePhotoRows = ownedClubIds.length
      ? await db.prepare(`SELECT r2_key FROM route_photos WHERE user_id=? OR club_id IN (${ownedPh})`).bind(userId, ...ownedClubIds).all<{ r2_key: string }>()
      : await db.prepare("SELECT r2_key FROM route_photos WHERE user_id=?").bind(userId).all<{ r2_key: string }>();
    for (const row of routePhotoRows.results || []) if (row.r2_key) keys.add(row.r2_key);

    for (const clubId of ownedClubIds) {
      keys.add(`clean-v535/club-logo/${clubId}/logo`);
      for (const key of await listR2Keys(bucket, `clean-v539/${clubId}/`)) keys.add(key);
    }
    try {
      const clubRows = await db.prepare("SELECT id AS id FROM clubs UNION SELECT club_id AS id FROM club_memberships UNION SELECT club_id AS id FROM shared_events").all<{ id: string }>();
      for (const row of clubRows.results || []) {
        if (row.id && !ownedClubIds.includes(row.id)) {
          for (const key of await listR2Keys(bucket, `clean-v539/${row.id}/${userId}/`)) keys.add(key);
        }
      }
    } catch { /* kulüp listesi alınamazsa mevcut anahtarlar silinir */ }

    const keyList = [...keys].filter(Boolean);
    for (let index = 0; index < keyList.length; index += 20) {
      await Promise.all(keyList.slice(index, index + 20).map(key => bucket.delete(key)));
    }

    const statements: D1PreparedStatement[] = [];
    if (ownedClubIds.length) {
      const ownedEvents = `SELECT id FROM shared_events WHERE club_id IN (${ownedPh})`;
      statements.push(db.prepare(`DELETE FROM live_walkers WHERE event_id IN (${ownedEvents})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM live_safety_alerts WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM live_route_tracks WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM live_event_settings WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM route_photos WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM member_health WHERE event_id IN (${ownedEvents})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM event_responses WHERE event_id IN (${ownedEvents})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM shared_events WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM club_records_clean_v535 WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM club_memberships WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM club_settings WHERE club_id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM club_profiles WHERE id IN (${ownedPh})`).bind(...ownedClubIds));
      statements.push(db.prepare(`DELETE FROM clubs WHERE id IN (${ownedPh})`).bind(...ownedClubIds));
    }
    statements.push(db.prepare("DELETE FROM saved_routes WHERE club_id=?").bind(`clean-v433:${userId}`));
    statements.push(db.prepare("DELETE FROM route_photos WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM event_responses WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM live_walkers WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM live_safety_alerts WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM member_health WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM user_preferences WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM phone_verifications WHERE user_id=?").bind(userId));
    statements.push(db.prepare("DELETE FROM phone_login_codes WHERE user_id=? OR lower(email)=?").bind(userId, email));
    if (phone) statements.push(db.prepare("DELETE FROM phone_signup_codes WHERE phone=?").bind(phone));
    statements.push(db.prepare(`DELETE FROM club_memberships WHERE (user_id=? OR lower(email)=?)${ownedClubIds.length ? ` AND club_id NOT IN (${ownedPh})` : ""}`).bind(userId, email, ...ownedClubIds));
    statements.push(db.prepare(`DELETE FROM club_records_clean_v535 WHERE ${personalWhere}${ownedClubIds.length ? ` AND club_id NOT IN (${ownedPh})` : ""}`).bind(...personalParams, ...ownedClubIds));
    statements.push(db.prepare("DELETE FROM club_records_clean_v535 WHERE kind='admin_notification' AND id LIKE ?").bind(`%:${userId}`));
    statements.push(db.prepare("UPDATE club_records_clean_v535 SET created_by='deleted-user' WHERE created_by=?").bind(userId));
    statements.push(db.prepare("UPDATE club_memberships SET created_by='deleted-user' WHERE created_by=?").bind(userId));
    statements.push(db.prepare("UPDATE live_event_settings SET updated_by='deleted-user' WHERE updated_by=?").bind(userId));
    await db.batch(statements);

    for (const [sql, value] of [
      ["DELETE FROM club_assistants WHERE lower(email)=?", email],
      ["DELETE FROM club_assistants_clean_v433 WHERE lower(email)=?", email],
      ["DELETE FROM rate_limits WHERE key LIKE ?", `%${userId}%`],
    ] as const) {
      try { await db.prepare(sql).bind(value).run(); } catch { /* eski/opsiyonel tablo */ }
    }

    const now = new Date().toISOString();
    const eventRows = await db.prepare(
      "SELECT id,club_id,payload_json FROM shared_events WHERE json_extract(payload_json,'$.leadGuideUserId')=? OR json_extract(payload_json,'$.sweepGuideUserId')=? OR payload_json LIKE ?",
    ).bind(userId, userId, `%/${userId}/%`).all<{ id: number; club_id: string; payload_json: string }>();
    const eventUpdates: D1PreparedStatement[] = [];
    for (const row of eventRows.results || []) {
      const payload = parseObject(row.payload_json);
      if (!payload) continue;
      let changed = false;
      for (const [idField, nameField] of [["leadGuideUserId", "leadGuide"], ["sweepGuideUserId", "sweepGuide"]] as const) {
        if (payload[idField] === userId) {
          delete payload[idField];
          const name = typeof payload[nameField] === "string" ? payload[nameField].trim().toLocaleLowerCase("tr-TR") : "";
          if (name && knownNames.has(name)) payload[nameField] = "Silinmiş hesap";
          changed = true;
        }
      }
      const removedIds = new Set<string>();
      for (const field of ["photos", "archivePhotos"] as const) {
        if (!Array.isArray(payload[field])) continue;
        const original = payload[field] as unknown[];
        const filtered = original.filter(item => {
          if (!item || typeof item !== "object") return true;
          const record = item as Record<string, unknown>;
          const key = typeof record.key === "string" ? record.key : "";
          const url = typeof record.url === "string" ? record.url : "";
          const removed = Boolean(key && keys.has(key)) || (key.startsWith("clean-v539/") && key.includes(`/${userId}/`)) || url.includes(`/${userId}/`);
          if (removed && typeof record.id === "string") removedIds.add(record.id);
          return !removed;
        });
        if (filtered.length !== original.length) { payload[field] = filtered; changed = true; }
      }
      if (removedIds.size) {
        for (const field of ["coverPhotoId", "archiveCoverPhotoId"] as const) {
          if (typeof payload[field] === "string" && removedIds.has(payload[field] as string)) { delete payload[field]; changed = true; }
        }
      }
      if (changed) {
        eventUpdates.push(db.prepare("UPDATE shared_events SET payload_json=?,updated_at=? WHERE id=? AND club_id=?").bind(JSON.stringify(payload), now, row.id, row.club_id));
      }
    }
    if (eventUpdates.length) await db.batch(eventUpdates);

    try {
      await deleteSupabaseAccount(userId);
    } catch (error) {
      if (error instanceof PhoneLoginError) throw new AccountDeletionError(error.message, error.status);
      throw error;
    }
    await invalidateAuthenticatedIdentityCache(identity.authorization, new URL(request.url).origin);
    return jsonWithCookies({ ok: true }, 200, clearSessionCookieHeaders());
  } catch (error) {
    if (error instanceof IdentityError) return identityFailure(error);
    if (error instanceof AccountDeletionError || error instanceof PhoneLoginError) {
      return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    }
    return Response.json({ error: "Hesap silinemedi. Lütfen tekrar deneyin." }, { status: 503, headers: noStore });
  }
}
