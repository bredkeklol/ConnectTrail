// Çevrimdışıyken kaydedilen rota POST isteklerini yerel kuyrukta tutar.
// Bu modül Node testlerinde de doğrudan çalışsın diye tarayıcı API'lerine bağımlı değildir.
export type RouteWriteBody = Record<string, unknown>;

export type PendingRouteWrite = {
  routeKey: string;
  body: RouteWriteBody;
  queuedAt: number;
};

export type RouteWriteStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type RouteWriteSendResult = { ok: boolean; status?: number };

export const PENDING_ROUTE_WRITES_STORAGE_KEY = "connecttrail-pending-route-writes-v1";
const MAX_PENDING_ROUTE_WRITES = 200;

export function routeWriteKey(body: RouteWriteBody, fallback: string) {
  const key = typeof body.routeKey === "string" ? body.routeKey.trim() : "";
  return key || fallback;
}

const normalizeQueue = (value: unknown): PendingRouteWrite[] => {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, PendingRouteWrite>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Partial<PendingRouteWrite>;
    const body = record.body && typeof record.body === "object" && !Array.isArray(record.body)
      ? record.body as RouteWriteBody
      : null;
    const routeKey = record.routeKey || (body ? routeWriteKey(body, "") : "");
    if (!body || !routeKey) continue;
    byKey.set(routeKey, { routeKey, body, queuedAt: Number(record.queuedAt) || 0 });
  }
  return [...byKey.values()];
};

export function readPendingRouteWrites(storage: RouteWriteStorage): PendingRouteWrite[] {
  try {
    return normalizeQueue(JSON.parse(storage.getItem(PENDING_ROUTE_WRITES_STORAGE_KEY) || "[]"));
  } catch {
    return [];
  }
}

const writeQueue = (storage: RouteWriteStorage, queue: PendingRouteWrite[]) => {
  try {
    storage.setItem(PENDING_ROUTE_WRITES_STORAGE_KEY, JSON.stringify(queue.slice(-MAX_PENDING_ROUTE_WRITES)));
  } catch {
    /* Yerel kuyruk yazılamadı; mevcut çağrı yine de tamamlanır. */
  }
};

export function queueRouteWrite(storage: RouteWriteStorage, body: RouteWriteBody, now = Date.now()): PendingRouteWrite[] {
  const queue = readPendingRouteWrites(storage);
  const routeKey = routeWriteKey(body, `offline:${now}-${Math.random().toString(36).slice(2, 10)}`);
  const entry: PendingRouteWrite = { routeKey, body: { ...body, routeKey }, queuedAt: now };
  const next = [...queue.filter(item => item.routeKey !== routeKey), entry];
  writeQueue(storage, next);
  return next;
}

export async function flushPendingRouteWrites({
  storage,
  send,
}: {
  storage: RouteWriteStorage;
  send: (body: RouteWriteBody) => Promise<RouteWriteSendResult>;
}): Promise<{ synced: number; remaining: number }> {
  const initial = readPendingRouteWrites(storage);
  let synced = 0;
  for (const entry of initial) {
    let result: RouteWriteSendResult;
    try {
      result = await send(entry.body);
    } catch {
      break;
    }
    if (!result.ok && result.status !== 410 && result.status !== 400) {
      // Ağ hatasında kalan kayıtları da koru ve dur; sunucu hatasında sıradakini dene.
      if (typeof result.status !== "number") break;
      continue;
    }
    // Gönderim sırasında kuyruğa eklenen yeni kayıtları kaybetmemek için güncel kuyruğu oku.
    const current = readPendingRouteWrites(storage);
    writeQueue(storage, current.filter(item => item.routeKey !== entry.routeKey));
    if (result.ok) synced++;
  }
  return { synced, remaining: readPendingRouteWrites(storage).length };
}
