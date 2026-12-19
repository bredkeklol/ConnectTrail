import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const savedRoutes = sqliteTable("saved_routes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clubId: text("club_id").notNull(),
  routeKey: text("route_key"),
  name: text("name").notNull(),
  completedAt: text("completed_at").notNull(),
  distanceKm: real("distance_km").notNull(),
  durationSeconds: integer("duration_seconds").notNull(),
  movingDurationSeconds: integer("moving_duration_seconds").notNull().default(0),
  elevationGainM: integer("elevation_gain_m").notNull().default(0),
  minElevationM: integer("min_elevation_m").notNull().default(0),
  maxElevationM: integer("max_elevation_m").notNull().default(0),
  averageSpeedKmh: real("average_speed_kmh").notNull().default(0),
  maxSpeedKmh: real("max_speed_kmh").notNull().default(0),
  routeType: text("route_type").notNull().default("Tek yön"),
  activity: text("activity").notNull().default("walk"),
  routeMode: text("route_mode").notNull().default("recorded"),
  status: text("status").notNull().default("completed"),
  startName: text("start_name").notNull().default(""),
  endName: text("end_name").notNull().default(""),
  notes: text("notes").notNull().default(""),
  stepCount: integer("step_count").notNull().default(0),
  metadataJson: text("metadata_json").notNull().default("{}"),
  guideName: text("guide_name").notNull(),
  pointsJson: text("points_json").notNull(),
  elevationProfileJson: text("elevation_profile_json").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
}, table => ({
  ownerKey: uniqueIndex("saved_routes_owner_key_idx").on(table.clubId, table.routeKey),
}));

export const clubProfiles = sqliteTable("club_profiles", {
  managerName: text("manager_name").notNull().default(""),
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull().default(""),
  country: text("country").notNull().default(""),
  province: text("province").notNull().default(""),
  district: text("district").notNull().default(""),
  instagram: text("instagram").notNull().default(""),
  facebook: text("facebook").notNull().default(""),
  updatedAt: text("updated_at").notNull(),
});

export const clubs = sqliteTable("clubs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const clubMemberships = sqliteTable("club_memberships", {
  id: text("id").primaryKey(),
  clubId: text("club_id").notNull(),
  userId: text("user_id"),
  email: text("email").notNull(),
  role: text("role").notNull(),
  status: text("status").notNull().default("active"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
}, table => ({
  clubEmail: uniqueIndex("club_memberships_club_email_idx").on(table.clubId, table.email),
  userEmail: index("club_memberships_user_email_idx").on(table.userId, table.email),
}));

export const clubAssistants = sqliteTable("club_assistants", {
  email: text("email").primaryKey(),
  createdAt: text("created_at").notNull(),
  grantedBy: text("granted_by").notNull(),
});

export const cleanClubAssistants = sqliteTable("club_assistants_clean_v433", {email:text("email").primaryKey(),createdAt:text("created_at").notNull(),grantedBy:text("granted_by").notNull()});

export const sharedEvents = sqliteTable("shared_events", {
  id: integer("id").primaryKey(),
  clubId: text("club_id").notNull().default("primary-club-clean-v433"),
  payloadJson: text("payload_json").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const eventResponses = sqliteTable("event_responses", {
  eventId: integer("event_id").notNull(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull(),
  approved: integer("approved").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
}, table => ({
  pk: primaryKey({columns:[table.eventId,table.userId]}),
}));

export const liveWalkers = sqliteTable("live_walkers", {
  eventId: integer("event_id").notNull(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  latitude: real("latitude").notNull(),
  longitude: real("longitude").notNull(),
  avatarKey: text("avatar_key"),
  updatedAt: integer("updated_at").notNull(),
}, table => ({
  pk: primaryKey({columns:[table.eventId,table.userId]}),
}));

export const liveSafetyAlerts = sqliteTable("live_safety_alerts", {
  id: text("id").primaryKey(),
  eventId: integer("event_id").notNull(),
  clubId: text("club_id").notNull(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  latitude: real("latitude").notNull(),
  longitude: real("longitude").notNull(),
  distanceM: integer("distance_m"),
  createdAt: integer("created_at").notNull(),
}, table => ({
  eventCreated: index("live_safety_alerts_event_created").on(table.eventId, table.createdAt),
}));

export const liveRouteTracks = sqliteTable("live_route_tracks", {
  eventId: integer("event_id").primaryKey(),
  clubId: text("club_id").notNull(),
  startedAt: integer("started_at").notNull(),
  pointsJson: text("points_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const liveEventSettings = sqliteTable("live_event_settings", {
  eventId: integer("event_id").primaryKey(),
  clubId: text("club_id").notNull(),
  offRouteLimitM: integer("off_route_limit_m").notNull().default(40),
  dataSendIntervalS: integer("data_send_interval_s").notNull().default(40),
  updatedBy: text("updated_by").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const clubRecords = sqliteTable("club_records_clean_v535", {
  id: text("id").primaryKey(),
  clubId: text("club_id").notNull().default("primary-club-clean-v433"),
  kind: text("kind").notNull(),
  payloadJson: text("payload_json").notNull(),
  targetUserId: text("target_user_id"),
  targetPhone: text("target_phone"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, table => ({
  kindTarget: index("club_records_kind_target_idx").on(table.kind,table.targetUserId,table.targetPhone),
}));

export const phoneVerifications = sqliteTable("phone_verifications", {
  userId: text("user_id").primaryKey(),
  phone: text("phone").notNull(),
  status: text("status").notNull().default("pending"),
  codeSalt: text("code_salt"),
  codeHash: text("code_hash"),
  expiresAt: integer("expires_at"),
  attempts: integer("attempts").notNull().default(0),
  lastSentAt: integer("last_sent_at").notNull().default(0),
  verifiedAt: integer("verified_at"),
  updatedAt: integer("updated_at").notNull(),
});

export const phoneLoginCodes = sqliteTable("phone_login_codes", {
  phone: text("phone").primaryKey(),
  userId: text("user_id").notNull(),
  email: text("email").notNull(),
  codeSalt: text("code_salt"),
  codeHash: text("code_hash"),
  expiresAt: integer("expires_at"),
  attempts: integer("attempts").notNull().default(0),
  lastSentAt: integer("last_sent_at").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const netgsmTokens = sqliteTable("netgsm_tokens", {
  id: text("id").primaryKey(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  expiresAt: integer("expires_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
