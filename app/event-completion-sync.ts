// Çevrimdışıyken kapatılan canlı yürüyüşlerin etkinlik tamamlama yazımlarını
// yerel kuyrukta tutar ve bağlantı gelince /api/events'e gönderir.
export type EventCompletionBody = Record<string, unknown>;

export type PendingEventCompletion = {
  eventId: number;
  event: EventCompletionBody;
  queuedAt: number;
};

export type EventCompletionStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type EventCompletionSendResult = { ok: boolean; status?: number };

export const PENDING_EVENT_COMPLETIONS_STORAGE_KEY = "connecttrail-pending-event-completions-v1";
const MAX_PENDING_EVENT_COMPLETIONS = 50;

const normalizePendingEventCompletions = (value: unknown): PendingEventCompletion[] => {
  if (!Array.isArray(value)) return [];
  const byEventId = new Map<number, PendingEventCompletion>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Partial<PendingEventCompletion>;
    const event = record.event && typeof record.event === "object" && !Array.isArray(record.event)
      ? record.event as EventCompletionBody
      : null;
    const eventId = Number(record.eventId ?? event?.id);
    const completedAt = typeof event?.completedAt === "string" ? event.completedAt : "";
    if (!event || !Number.isSafeInteger(eventId) || eventId <= 0 || !Number.isFinite(Date.parse(completedAt))) continue;
    byEventId.set(eventId, { eventId, event: { ...event, id: eventId, completedAt }, queuedAt: Number(record.queuedAt) || 0 });
  }
  return [...byEventId.values()];
};

export function readPendingEventCompletions(storage: EventCompletionStorage): PendingEventCompletion[] {
  try {
    return normalizePendingEventCompletions(JSON.parse(storage.getItem(PENDING_EVENT_COMPLETIONS_STORAGE_KEY) || "[]"));
  } catch {
    return [];
  }
}

const writeEventCompletionQueue = (storage: EventCompletionStorage, queue: PendingEventCompletion[]) => {
  try {
    storage.setItem(PENDING_EVENT_COMPLETIONS_STORAGE_KEY, JSON.stringify(queue.slice(-MAX_PENDING_EVENT_COMPLETIONS)));
  } catch {
    /* Yerel kuyruk yazılamadı; mevcut çağrı yine de tamamlanır. */
  }
};

export function queueEventCompletion(storage: EventCompletionStorage, event: EventCompletionBody, now = Date.now()): PendingEventCompletion[] {
  const eventId = Number(event.id);
  const completedAt = typeof event.completedAt === "string" ? event.completedAt : "";
  if (!Number.isSafeInteger(eventId) || eventId <= 0 || !Number.isFinite(Date.parse(completedAt))) return readPendingEventCompletions(storage);
  const queuedEvent: EventCompletionBody = { id: eventId, completedAt };
  if (Array.isArray(event.routePoints)) queuedEvent.routePoints = event.routePoints;
  if (Number.isFinite(Number(event.routeDistanceKm))) queuedEvent.routeDistanceKm = Number(event.routeDistanceKm);
  const queue = readPendingEventCompletions(storage);
  const entry: PendingEventCompletion = { eventId, event: queuedEvent, queuedAt: now };
  const next = [...queue.filter(item => item.eventId !== eventId), entry];
  writeEventCompletionQueue(storage, next);
  return next;
}

export async function flushPendingEventCompletions({
  storage,
  send,
}: {
  storage: EventCompletionStorage;
  send: (event: EventCompletionBody) => Promise<EventCompletionSendResult>;
}): Promise<{ synced: number; remaining: number }> {
  const initial = readPendingEventCompletions(storage);
  let synced = 0;
  for (const entry of initial) {
    let result: EventCompletionSendResult;
    try {
      result = await send(entry.event);
    } catch {
      break;
    }
    if (!result.ok && result.status !== 410 && result.status !== 400 && result.status !== 404) {
      if (typeof result.status !== "number") break;
      continue;
    }
    const current = readPendingEventCompletions(storage);
    writeEventCompletionQueue(storage, current.filter(item => item.eventId !== entry.eventId));
    if (result.ok) synced++;
  }
  return { synced, remaining: readPendingEventCompletions(storage).length };
}

export function preserveLocalEventCompletion<T extends Record<string, unknown>>(remote: T, local?: Record<string, unknown> | null): T {
  const completedAt = typeof local?.completedAt === "string" ? local.completedAt : "";
  if (!completedAt || typeof remote.completedAt === "string" && remote.completedAt) return remote;
  const merged: Record<string, unknown> = {...remote, published: false, completedAt};
  if (typeof local?.route === "string") merged.route = local.route;
  if (Array.isArray(local?.routePoints)) merged.routePoints = local.routePoints;
  if (Number.isFinite(Number(local?.routeDistanceKm))) merged.routeDistanceKm = Number(local?.routeDistanceKm);
  return merged as T;
}
