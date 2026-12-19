export type EventAccessViewer={id:string;email:string};

/** Visibility rule: active member of the event's club, approved participant
 * of the event, or an assigned lead/sweep guide. */
export function visibleEventCondition(alias:string,viewer:EventAccessViewer){
  const scope=alias?`${alias}.`:"";
  const email=viewer.email.trim().toLowerCase();
  const sql=`(EXISTS (SELECT 1 FROM club_memberships m WHERE m.club_id=${scope}club_id AND m.status='active' AND (m.user_id=? OR lower(m.email)=?))
    OR EXISTS (SELECT 1 FROM event_responses r WHERE r.event_id=${scope}id AND r.user_id=? AND r.status='joining' AND r.approved=1)
    OR COALESCE(json_extract(${scope}payload_json,'$.leadGuideUserId'),'')=?
    OR COALESCE(json_extract(${scope}payload_json,'$.sweepGuideUserId'),'')=?
    OR EXISTS (SELECT 1 FROM club_records_clean_v535 g WHERE g.club_id=${scope}club_id AND g.kind='guide' AND g.target_user_id=? AND (
      (COALESCE(json_extract(${scope}payload_json,'$.leadGuideUserId'),'')='' AND lower(trim(COALESCE(json_extract(g.payload_json,'$.name'),'')))=lower(trim(COALESCE(json_extract(${scope}payload_json,'$.leadGuide'),''))))
      OR (COALESCE(json_extract(${scope}payload_json,'$.sweepGuideUserId'),'')='' AND lower(trim(COALESCE(json_extract(g.payload_json,'$.name'),'')))=lower(trim(COALESCE(json_extract(${scope}payload_json,'$.sweepGuide'),''))))
    )))`;
  return {sql,params:[viewer.id,email,viewer.id,viewer.id,viewer.id,viewer.id]};
}

export async function canAccessEvent(db:D1Database,eventId:number,viewer:EventAccessViewer){
  const condition=visibleEventCondition("e",viewer);
  const row=await db.prepare(`SELECT 1 AS allowed FROM shared_events e WHERE e.id=? AND ${condition.sql} LIMIT 1`).bind(eventId,...condition.params).first<{allowed:number}>();
  return Boolean(row?.allowed);
}
