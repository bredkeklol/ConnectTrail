import type { RoutePoint } from "./route-types";

export type OfflineTileStyle = "map" | "satellite" | "terrain";
export type OfflineBounds = { north: number; south: number; east: number; west: number };
export type OfflineTile = { z: number; x: number; y: number };
export type OfflineMapArea = {
  id: string;
  name: string;
  style: OfflineTileStyle;
  minZoom: number;
  maxZoom: number;
  bounds: OfflineBounds;
  tileCount: number;
  bytes: number;
  createdAt: number;
};
export type OfflineDownloadProgress = { completed: number; total: number; bytes: number; failed: number };
export type OfflineSelectionOptions = {
  style: OfflineTileStyle;
  minZoom: number;
  maxZoom: number;
  bounds?: OfflineBounds | null;
  points?: RoutePoint[];
  bufferMeters?: number;
};

export const OFFLINE_TILE_CACHE = "connecttrail-offline-tiles-v1";
export const AUTO_TILE_CACHE = "connecttrail-auto-tiles-v1";
export const OFFLINE_AREAS_STORAGE_KEY = "connecttrail-offline-map-areas-v1";
export const OFFLINE_AREA_KEYS_PREFIX = "connecttrail-offline-area/";
export const DEFAULT_ROUTE_BUFFER_METERS = 2000;
export const MAX_OFFLINE_TILES = 12000;
export const OFFLINE_SATELLITE_ROUTE_MIN_ZOOM = 14;
export const OFFLINE_SATELLITE_ROUTE_MAX_ZOOM = 17;
export const OFFLINE_AVERAGE_TILE_BYTES: Record<OfflineTileStyle, number> = {
  map: 22000,
  satellite: 48000,
  terrain: 36000,
};

const MAX_ZOOM = 18;
const TILE_SIZE = 256;
const EARTH_CIRCUMFERENCE_METERS = 40075016.686;
const DOWNLOAD_CONCURRENCY = 4;

export function normalizeOfflineStyle(value: unknown): OfflineTileStyle {
  return value === "satellite" || value === "terrain" ? value : "map";
}

export function offlineTileApiUrl(style: OfflineTileStyle, zoom: number, x: number, y: number, highDensity = false) {
  return `/api/map-tile?z=${zoom}&x=${x}&y=${y}&style=${style}${highDensity ? "&scale=2" : ""}`;
}

export function offlineTileCacheKey(origin: string, style: OfflineTileStyle, zoom: number, x: number, y: number) {
  return `${origin.replace(/\/+$/, "")}/api/map-tile?z=${zoom}&x=${x}&y=${y}&style=${style}`;
}

export function offlineAreaKeysCacheKey(origin: string, areaId: string) {
  return `${origin.replace(/\/+$/, "")}/${OFFLINE_AREA_KEYS_PREFIX}${areaId}`;
}

export function offlineTileKey(zoom: number, x: number, y: number) {
  return `${zoom}/${x}/${y}`;
}

/** Same Web Mercator projection used by the map components in app/page.tsx. */
export function offlineTileWorldPoint(lat: number, lon: number, zoom: number) {
  const scale = TILE_SIZE * 2 ** zoom;
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const sin = Math.sin(clamped * Math.PI / 180);
  return {
    x: (lon + 180) / 360 * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

export function offlineRoutePointFromWorld(x: number, y: number, zoom: number): RoutePoint {
  const scale = TILE_SIZE * 2 ** zoom;
  const lon = x / scale * 360 - 180;
  const n = Math.PI - 2 * Math.PI * y / scale;
  return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lon };
}

export function offlineViewBounds(center: { lat: number; lon: number }, zoom: number, width: number, height: number, paddingRatio = 0.08): OfflineBounds {
  const centerWorld = offlineTileWorldPoint(center.lat, center.lon, zoom);
  const halfWidth = Math.max(1, width) * (0.5 + paddingRatio);
  const halfHeight = Math.max(1, height) * (0.5 + paddingRatio);
  const northWest = offlineRoutePointFromWorld(centerWorld.x - halfWidth, centerWorld.y - halfHeight, zoom);
  const southEast = offlineRoutePointFromWorld(centerWorld.x + halfWidth, centerWorld.y + halfHeight, zoom);
  return {
    north: Math.max(-85.0511, Math.min(85.0511, northWest.lat)),
    south: Math.max(-85.0511, Math.min(85.0511, southEast.lat)),
    west: Math.max(-180, Math.min(180, northWest.lon)),
    east: Math.max(-180, Math.min(180, southEast.lon)),
  };
}

export function offlineRouteBounds(points: RoutePoint[], bufferMeters = DEFAULT_ROUTE_BUFFER_METERS): OfflineBounds | null {
  const valid = points.filter(point => point && Number.isFinite(point.lat) && Number.isFinite(point.lon));
  if (!valid.length) return null;
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const point of valid) {
    minLat = Math.min(minLat, point.lat);
    maxLat = Math.max(maxLat, point.lat);
    minLon = Math.min(minLon, point.lon);
    maxLon = Math.max(maxLon, point.lon);
  }
  const centerLat = (minLat + maxLat) / 2;
  const latPad = Math.max(0, bufferMeters) / 110540;
  const lonPad = Math.max(0, bufferMeters) / (111320 * Math.max(0.05, Math.cos(centerLat * Math.PI / 180)));
  return {
    north: Math.min(85.0511, maxLat + latPad),
    south: Math.max(-85.0511, minLat - latPad),
    west: Math.max(-180, minLon - lonPad),
    east: Math.min(180, maxLon + lonPad),
  };
}

function clampedTileRange(bounds: OfflineBounds, zoom: number) {
  const maxIndex = 2 ** zoom - 1;
  const tileCount = 2 ** zoom;
  const xForLon = (lon: number) => Math.max(0, Math.min(maxIndex, Math.floor((lon + 180) / 360 * tileCount)));
  const yForLat = (lat: number) => Math.max(0, Math.min(maxIndex, Math.floor(offlineTileWorldPoint(lat, 0, zoom).y / TILE_SIZE)));
  const westX = xForLon(Math.min(bounds.west, bounds.east));
  const eastX = xForLon(Math.max(bounds.west, bounds.east));
  const northY = yForLat(Math.max(bounds.north, bounds.south));
  const southY = yForLat(Math.min(bounds.north, bounds.south));
  return { minX: westX, maxX: eastX, minY: northY, maxY: southY };
}

function sampleRoutePoints(points: RoutePoint[], maxPoints: number) {
  if (points.length <= maxPoints) return points;
  const sampled: RoutePoint[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let index = 0; index < maxPoints; index++) sampled.push(points[Math.round(index * step)]);
  return sampled;
}

function distanceToPolylinePixels(px: number, py: number, polyline: Array<{ x: number; y: number }>) {
  let best = Infinity;
  for (let index = 1; index < polyline.length; index++) {
    const a = polyline[index - 1], b = polyline[index];
    const dx = b.x - a.x, dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lengthSq)) : 0;
    const distance = Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
    if (distance < best) best = distance;
  }
  return best;
}

/**
 * Builds the deterministic tile list for an offline download.
 * Routes only download a corridor around the polyline; free areas use the full bounds.
 */
export function offlineTilesForSelection(options: OfflineSelectionOptions): OfflineTile[] {
  const minZoom = Math.max(0, Math.min(MAX_ZOOM, Math.floor(options.minZoom)));
  const maxZoom = Math.max(minZoom, Math.min(MAX_ZOOM, Math.floor(options.maxZoom)));
  const points = (options.points || []).filter(point => point && Number.isFinite(point.lat) && Number.isFinite(point.lon));
  const useRoute = points.length > 1;
  const bufferMeters = Math.max(0, options.bufferMeters ?? DEFAULT_ROUTE_BUFFER_METERS);
  const bounds = options.bounds || (useRoute ? offlineRouteBounds(points, bufferMeters) : null);
  if (!bounds) return [];
  const tiles: OfflineTile[] = [];
  for (let zoom = minZoom; zoom <= maxZoom; zoom++) {
    const { minX, maxX, minY, maxY } = clampedTileRange(bounds, zoom);
    if (!useRoute) {
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) tiles.push({ z: zoom, x, y });
      }
      continue;
    }
    const tileCount = 2 ** zoom;
    const projected = sampleRoutePoints(points, 360).map(point => {
      const world = offlineTileWorldPoint(point.lat, point.lon, zoom);
      return { x: world.x, y: world.y };
    });
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const centerX = (x + 0.5) * TILE_SIZE;
        const centerY = (y + 0.5) * TILE_SIZE;
        const center = offlineRoutePointFromWorld(centerX, centerY, zoom);
        const metersPerPixel = EARTH_CIRCUMFERENCE_METERS * Math.max(0.05, Math.cos(center.lat * Math.PI / 180)) / (TILE_SIZE * tileCount);
        const tolerance = bufferMeters / metersPerPixel + TILE_SIZE * 0.75;
        if (distanceToPolylinePixels(centerX, centerY, projected) <= tolerance) tiles.push({ z: zoom, x, y });
      }
    }
  }
  return tiles;
}

/**
 * Plans the satellite route download at z14–z17 without exceeding the tile limit.
 * If z17 would exceed MAX_OFFLINE_TILES, the highest zoom is lowered until the route fits.
 */
export function planOfflineRouteSatelliteDownload(points: RoutePoint[]): { minZoom: number; maxZoom: number; tileCount: number } | null {
  const valid = (points || []).filter(point => point && Number.isFinite(point.lat) && Number.isFinite(point.lon));
  if (valid.length <= 1) return null;
  for (let maxZoom = OFFLINE_SATELLITE_ROUTE_MAX_ZOOM; maxZoom >= OFFLINE_SATELLITE_ROUTE_MIN_ZOOM; maxZoom--) {
    const tiles = offlineTilesForSelection({ style: "satellite", minZoom: OFFLINE_SATELLITE_ROUTE_MIN_ZOOM, maxZoom, points: valid, bufferMeters: DEFAULT_ROUTE_BUFFER_METERS });
    if (tiles.length > 0 && tiles.length <= MAX_OFFLINE_TILES) {
      return { minZoom: OFFLINE_SATELLITE_ROUTE_MIN_ZOOM, maxZoom, tileCount: tiles.length };
    }
  }
  return null;
}

export function estimateOfflineSelection(options: OfflineSelectionOptions) {
  const style = normalizeOfflineStyle(options.style);
  const tiles = offlineTilesForSelection({ ...options, style });
  return { tiles, count: tiles.length, bytes: tiles.length * OFFLINE_AVERAGE_TILE_BYTES[style] };
}

export function formatOfflineBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("tr-TR")} KB`;
}

function hasWindow() {
  return typeof window !== "undefined";
}

export function readOfflineAreas(): OfflineMapArea[] {
  if (!hasWindow()) return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(OFFLINE_AREAS_STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Partial<OfflineMapArea> => Boolean(item && typeof item === "object" && typeof item.id === "string"))
      .map(item => ({
        id: String(item.id),
        name: typeof item.name === "string" && item.name.trim() ? item.name : "Harita alanı",
        style: normalizeOfflineStyle(item.style),
        minZoom: Number.isFinite(item.minZoom) ? Number(item.minZoom) : 10,
        maxZoom: Number.isFinite(item.maxZoom) ? Number(item.maxZoom) : 16,
        bounds: item.bounds && typeof item.bounds === "object" ? item.bounds as OfflineBounds : { north: 0, south: 0, east: 0, west: 0 },
        tileCount: Number.isFinite(item.tileCount) ? Number(item.tileCount) : 0,
        bytes: Number.isFinite(item.bytes) ? Number(item.bytes) : 0,
        createdAt: Number.isFinite(item.createdAt) ? Number(item.createdAt) : 0,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

function writeOfflineAreas(areas: OfflineMapArea[]) {
  if (!hasWindow()) return;
  try {
    window.localStorage.setItem(OFFLINE_AREAS_STORAGE_KEY, JSON.stringify(areas));
  } catch { /* Depolama doluysa eski liste korunur; indirilen döşemeler önbellekte kalır. */ }
}

function offlineHttpHeaders(): Record<string, string> {
  // Session tokens live in HttpOnly cookies; same-origin fetch sends them automatically.
  return { "x-connecttrail-offline-download": "1" };
}

function offlineDelay(ms: number, signal?: AbortSignal) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  if (signal?.aborted) {
    reject(new DOMException("Aborted", "AbortError"));
    return promise;
  }
  const onAbort = () => {
    clearTimeout(timer);
    reject(new DOMException("Aborted", "AbortError"));
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
}

export async function downloadOfflineArea(
  options: OfflineSelectionOptions & { name?: string },
  onProgress?: (progress: OfflineDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<OfflineMapArea> {
  if (typeof caches === "undefined" || !hasWindow()) throw new Error("Bu cihaz çevrimdışı harita deposunu desteklemiyor");
  const style = normalizeOfflineStyle(options.style);
  const bounds = options.bounds || (options.points && options.points.length > 1 ? offlineRouteBounds(options.points, options.bufferMeters ?? DEFAULT_ROUTE_BUFFER_METERS) : null);
  if (!bounds) throw new Error("İndirilecek harita alanı bulunamadı");
  const tiles = offlineTilesForSelection({ ...options, style, bounds });
  if (!tiles.length) throw new Error("İndirilecek harita alanı bulunamadı");
  if (tiles.length > MAX_OFFLINE_TILES) {
    throw new Error(`Bu alan ${tiles.length} harita döşemesi içeriyor · En fazla ${MAX_OFFLINE_TILES} döşeme indirilebilir. Yakınlaştırma seviyesini düşürün.`);
  }
  const cache = await caches.open(OFFLINE_TILE_CACHE);
  const origin = window.location.origin;
  const headers = offlineHttpHeaders();
  const total = tiles.length;
  let completed = 0, bytes = 0, failed = 0, firstError = "";
  let fatalError = "";
  const keys: string[] = [];
  const addedKeys: string[] = [];
  let cursor = 0;
  let reported = -1;
  const report = () => {
    if (reported === completed) return;
    reported = completed;
    onProgress?.({ completed, total, bytes, failed });
  };
  report();
  const downloadOne = async (tile: OfflineTile) => {
    const key = offlineTileCacheKey(origin, style, tile.z, tile.x, tile.y);
    if (await cache.match(key)) {
      keys.push(offlineTileKey(tile.z, tile.x, tile.y));
      return;
    }
    let attempt = 0;
    while (true) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      try {
        const response = await fetch(offlineTileApiUrl(style, tile.z, tile.x, tile.y), { headers, signal });
        if (response.status === 429 && attempt < 4) {
          attempt++;
          await offlineDelay(1500 * attempt, signal);
          continue;
        }
        if (!response.ok) {
          let detail = "";
          try { const payload = await response.json() as { error?: unknown }; if (typeof payload.error === "string") detail = payload.error; } catch { /* gövde JSON değilse yoksay */ }
          if (response.status === 401 || (response.status === 403 && !detail)) throw new Error("Oturum doğrulanamadı · Lütfen yeniden giriş yapın");
          throw new Error(detail || (response.status === 429 ? "Harita istek sınırına ulaşıldı · Lütfen biraz bekleyip tekrar deneyin" : `Harita sunucusu ${response.status} yanıtı verdi`));
        }
        const contentType = response.headers.get("content-type") || "image/png";
        if (!contentType.toLowerCase().startsWith("image/")) throw new Error("Harita sunucusu geçersiz yanıt verdi");
        const blob = await response.blob();
        if (!blob.size) throw new Error("Boş harita döşemesi alındı");
        await cache.put(key, new Response(blob, {
          status: 200,
          headers: { "content-type": contentType, "cache-control": "public, max-age=31536000" },
        }));
        addedKeys.push(key);
        keys.push(offlineTileKey(tile.z, tile.x, tile.y));
        bytes += blob.size;
        return;
      } catch (error) {
        if (signal?.aborted || (error as Error)?.name === "AbortError") throw error;
        if ((error as Error)?.name === "QuotaExceededError") {
          fatalError = "Cihaz depolama alanı doldu · Kayıtlı alanlardan bazılarını silin";
          failed++;
          if (!firstError) firstError = fatalError;
          return;
        }
        const message = error instanceof Error ? error.message : "Harita döşemesi indirilemedi";
        if (message.includes("istek sınırına") && attempt < 4) {
          attempt++;
          await offlineDelay(1500 * attempt, signal);
          continue;
        }
        if (attempt < 2 && !message.startsWith("Harita sunucusu") && !message.startsWith("Oturum doğrulanamadı") && !message.includes("yapılandırılmalı")) {
          attempt++;
          await offlineDelay(1200 * attempt, signal);
          continue;
        }
        failed++;
        if (!firstError) firstError = message;
        return;
      }
    }
  };
  const worker = async () => {
    while (!fatalError) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const index = cursor++;
      if (index >= tiles.length) return;
      await downloadOne(tiles[index]);
      completed++;
      report();
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, tiles.length) }, () => worker()));
    if (fatalError) throw new Error(fatalError);
    if (failed > 0) {
      throw new Error(failed === total ? (firstError || "Harita döşemeleri indirilemedi") : `${failed} harita döşemesi indirilemedi · ${firstError || "Bağlantıyı kontrol edip yeniden deneyin"}`);
    }
    const minZoom = Math.max(0, Math.min(MAX_ZOOM, Math.floor(options.minZoom)));
    const maxZoom = Math.max(minZoom, Math.min(MAX_ZOOM, Math.floor(options.maxZoom)));
    const area: OfflineMapArea = {
      id: `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: (options.name || "").trim() || `Harita alanı · ${new Date().toLocaleDateString("tr-TR")}`,
      style,
      minZoom,
      maxZoom,
      bounds,
      tileCount: keys.length,
      bytes,
      createdAt: Date.now(),
    };
    await cache.put(offlineAreaKeysCacheKey(origin, area.id), new Response(JSON.stringify(keys), {
      headers: { "content-type": "application/json" },
    }));
    writeOfflineAreas([area, ...readOfflineAreas().filter(item => item.id !== area.id)]);
    return area;
  } catch (error) {
    await Promise.all(addedKeys.map(key => cache.delete(key).catch(() => false)));
    throw error;
  }
}

export async function removeOfflineArea(id: string): Promise<void> {
  const areas = readOfflineAreas();
  const area = areas.find(item => item.id === id);
  if (!area) return;
  if (typeof caches !== "undefined" && hasWindow()) {
    try {
      const cache = await caches.open(OFFLINE_TILE_CACHE);
      const origin = window.location.origin;
      const keysRequest = offlineAreaKeysCacheKey(origin, area.id);
      const sharedKeys = new Set<string>();
      for (const other of areas) {
        if (other.id === area.id) continue;
        const otherStored = await cache.match(offlineAreaKeysCacheKey(origin, other.id));
        if (!otherStored) continue;
        const otherKeys = await otherStored.json().catch(() => []) as unknown;
        if (!Array.isArray(otherKeys)) continue;
        for (const entry of otherKeys) {
          if (typeof entry === "string") sharedKeys.add(`${other.style}:${entry}`);
        }
      }
      const stored = await cache.match(keysRequest);
      if (stored) {
        const keys = await stored.json().catch(() => []) as unknown;
        if (Array.isArray(keys)) {
          await Promise.all(keys.map(entry => {
            if (typeof entry !== "string" || sharedKeys.has(`${area.style}:${entry}`)) return Promise.resolve(false);
            const [z, x, y] = entry.split("/").map(Number);
            if (![z, x, y].every(Number.isInteger)) return Promise.resolve(false);
            return cache.delete(offlineTileCacheKey(origin, area.style, z, x, y)).catch(() => false);
          }));
        }
        await cache.delete(keysRequest).catch(() => false);
      }
    } catch { /* Önbellek silinemezse liste yine güncellenir. */ }
  }
  writeOfflineAreas(areas.filter(item => item.id !== id));
}

export async function clearOfflineMapCaches(): Promise<void> {
  if (typeof caches !== "undefined") {
    await Promise.all([OFFLINE_TILE_CACHE, AUTO_TILE_CACHE].map(name => caches.delete(name).catch(() => false)));
  }
  if (hasWindow()) {
    try { window.localStorage.removeItem(OFFLINE_AREAS_STORAGE_KEY); } catch { /* yoksay */ }
  }
}

export async function offlineStorageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
  try {
    const estimate = await navigator.storage.estimate();
    return { usage: Number(estimate.usage) || 0, quota: Number(estimate.quota) || 0 };
  } catch {
    return null;
  }
}

export async function registerOfflineMapServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  const { protocol, hostname } = window.location;
  if (protocol !== "https:" && hostname !== "localhost" && hostname !== "127.0.0.1") return null;
  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    void registration.update().catch(() => undefined);
    return registration;
  } catch {
    return null;
  }
}
