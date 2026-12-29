const RETENTION_OPTIONS: Record<string, true> = { "7": true, "30": true, "90": true, "0": true };
const DEFAULT_RETENTION_DAYS = "30";
const DAY_MS = 86_400_000;

function parseRetention(raw: unknown): string {
  try {
    const payload = JSON.parse(String(raw || "{}")) as { retentionDays?: unknown };
    const value = typeof payload.retentionDays === "string" ? payload.retentionDays : "";
    return Object.prototype.hasOwnProperty.call(RETENTION_OPTIONS, value) ? value : DEFAULT_RETENTION_DAYS;
  } catch {
    return DEFAULT_RETENTION_DAYS;
  }
}

async function retentionForClub(db: D1Database, clubId: string): Promise<string> {
  try {
    const row = await db.prepare("SELECT payload_json FROM club_settings WHERE club_id=?").bind(clubId).first<{ payload_json: string }>();
    return row ? parseRetention(row.payload_json) : DEFAULT_RETENTION_DAYS;
  } catch {
    return DEFAULT_RETENTION_DAYS;
  }
}

async function safeRun(statement: Promise<unknown>) {
  try { await statement; } catch { /* eksik tablo eski dağıtımlarda göz ardı edilir */ }
}

async function purgeExpiredForClub(db: D1Database, clubId: string, retention: string, now: number) {
  if (retention === "0") return; // walk-end deletion is handled on completion
  const days = Number(retention);
  if (!Number.isFinite(days) || days <= 0) return;
  const cutoff = now - days * DAY_MS;
  await safeRun(db.prepare("DELETE FROM live_walkers WHERE updated_at<? AND event_id IN (SELECT id FROM shared_events WHERE club_id=?)").bind(cutoff, clubId).run());
  await safeRun(db.prepare("DELETE FROM live_safety_alerts WHERE club_id=? AND created_at<?").bind(clubId, cutoff).run());
  await safeRun(db.prepare("DELETE FROM live_route_tracks WHERE club_id=? AND updated_at<?").bind(clubId, cutoff).run());
  const cutoffDate = new Date(cutoff).toISOString().slice(0, 10);
  await safeRun(db.prepare("DELETE FROM member_health WHERE event_id IN (SELECT id FROM shared_events WHERE club_id=? AND substr(COALESCE(json_extract(payload_json,'$.completedAt'),json_extract(payload_json,'$.rawDate'),''),1,10)<?)").bind(clubId, cutoffDate).run());
}

/** Called when an event is completed: retention "0" removes that walk's live rows immediately. */
export async function applyEventRetentionOnComplete(db: D1Database, clubId: string, eventId: number, now = Date.now()) {
  const retention = await retentionForClub(db, clubId);
  if (retention !== "0") {
    await purgeExpiredForClub(db, clubId, retention, now);
    return;
  }
  await safeRun(db.prepare("DELETE FROM live_walkers WHERE event_id=?").bind(eventId).run());
  await safeRun(db.prepare("DELETE FROM live_safety_alerts WHERE event_id=? AND club_id=?").bind(eventId, clubId).run());
  await safeRun(db.prepare("DELETE FROM live_route_tracks WHERE event_id=? AND club_id=?").bind(eventId, clubId).run());
  await safeRun(db.prepare("DELETE FROM live_event_settings WHERE event_id=? AND club_id=?").bind(eventId, clubId).run());
  await safeRun(db.prepare("DELETE FROM member_health WHERE event_id=?").bind(eventId).run());
}

/** Daily maintenance purge used by the Worker scheduled handler. */
export async function purgeExpiredLiveData(db: D1Database | undefined | null, now = Date.now()) {
  if (!db) return { clubs: 0 };
  let clubIds: string[] = [];
  try {
    const rows = await db.prepare("SELECT id AS id FROM clubs UNION SELECT club_id AS id FROM club_settings UNION SELECT club_id AS id FROM shared_events").all<{ id: string }>();
    clubIds = [...new Set((rows.results || []).map(row => row.id).filter(Boolean))];
  } catch {
    return { clubs: 0 };
  }
  for (const clubId of clubIds) {
    const retention = await retentionForClub(db, clubId);
    await purgeExpiredForClub(db, clubId, retention, now);
  }
  return { clubs: clubIds.length };
}
