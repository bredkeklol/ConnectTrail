import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import type { Database, Statement } from "sql.js";
import {
  AUTO_TILE_CACHE,
  OFFLINE_TILE_CACHE,
  formatOfflineBytes,
  normalizeOfflineStyle,
  offlineTileApiUrl,
  offlineTileCacheKey,
  type OfflineBounds,
  type OfflineTileStyle,
} from "./offline-maps.ts";
import {
  currentNativeOfflineServerToken,
  getNativeOfflineServerState,
  isNativeOfflineServerSupported,
  syncNativeOfflineMapServer,
  type NativeOfflineTileMap,
} from "./native-offline-server.ts";

declare global {
  var __CONNECTTRAIL_SQL_WASM_URL__: string | undefined;
}

type NativeFilesystemBridge = { Filesystem: typeof Filesystem; Directory: typeof Directory };
type NativeFilesystemLoader = () => Promise<NativeFilesystemBridge | null>;

export type OfflineMbTilesMap = {
  id: string;
  name: string;
  fileName: string;
  style: OfflineTileStyle;
  storage: "native" | "browser";
  format: string;
  sizeBytes: number;
  tileCount: number;
  minZoom: number;
  maxZoom: number;
  bounds: OfflineBounds | null;
  createdAt: number;
};

export const OFFLINE_MBTILES_STORAGE_KEY = "connecttrail-offline-mbtiles-v1";
export const OFFLINE_MBTILES_FILES_CACHE = "connecttrail-mbtiles-files-v1";
export const OFFLINE_MBTILES_NATIVE_FOLDER = "ConnectTrail/Maps";
export const MAX_MBTILES_BYTES = 400 * 1024 * 1024;
const MAX_OBJECT_URLS = 600;

type SqlJsFactory = (config?: { locateFile?: (file: string) => string }) => Promise<{
  Database: new (data?: ArrayBuffer | Uint8Array | null) => Database;
}>;

type MbTilesReader = {
  meta: {
    name: string;
    format: string;
    scheme: "tms" | "xyz";
    tileCount: number;
    minZoom: number;
    maxZoom: number;
    bounds: OfflineBounds | null;
  };
  readTile: (zoom: number, x: number, y: number) => { bytes: Uint8Array; contentType: string } | null;
  close: () => void;
};

const readers = new Map<string, Promise<MbTilesReader>>();
const failedReaders = new Set<string>();
let nativeServerSync: Promise<void> | null = null;
let nativeServerSyncedVersion = -1;
const objectUrls = new Map<string, string>();
const tilesListeners = new Set<() => void>();
let tilesVersion = 0;
let sqlPromise: Promise<{ Database: new (data?: ArrayBuffer | Uint8Array | null) => Database }> | null = null;
let nativeFilesystemPromise: Promise<NativeFilesystemBridge | null> | null = null;
let nativeFilesystemLoader: NativeFilesystemLoader | null = null;

/** Capacitor Filesystem köprüsünü testlerde değiştirmek için DI noktası. */
export function setOfflineMbTilesNativeFilesystemLoader(loader: NativeFilesystemLoader | null) {
  nativeFilesystemLoader = loader;
  nativeFilesystemPromise = null;
}

export function subscribeOfflineTiles(listener: () => void) {
  tilesListeners.add(listener);
  return () => { tilesListeners.delete(listener); };
}

export function getOfflineTilesVersion() {
  return tilesVersion;
}

function notifyOfflineTilesChanged() {
  tilesVersion++;
  for (const listener of tilesListeners) listener();
}

export function offlineMbTilesCacheKey(origin: string, id: string) {
  return `${origin.replace(/\/+$/, "")}/__connecttrail_mbtiles__/${id}`;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function copyBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function cacheObjectUrl(key: string, blob: Blob) {
  const existing = objectUrls.get(key);
  if (existing) {
    objectUrls.delete(key);
    objectUrls.set(key, existing);
    return existing;
  }
  const url = URL.createObjectURL(blob);
  objectUrls.set(key, url);
  if (objectUrls.size > MAX_OBJECT_URLS) {
    const oldest = objectUrls.keys().next().value;
    if (oldest) {
      const oldUrl = objectUrls.get(oldest);
      objectUrls.delete(oldest);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
    }
  }
  return url;
}

function revokeObjectUrls(prefix: string) {
  for (const [key, url] of objectUrls) {
    if (!key.startsWith(prefix)) continue;
    objectUrls.delete(key);
    URL.revokeObjectURL(url);
  }
}

function getNativeFilesystem() {
  nativeFilesystemPromise ??= (async () => {
    if (nativeFilesystemLoader) return nativeFilesystemLoader();
    if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return null;
    return { Filesystem, Directory };
  })();
  return nativeFilesystemPromise;
}

function loadSqlJs() {
  sqlPromise ??= (async () => {
    // sql.js + WASM (~700 KB) yalnızca MBTiles kullanıldığında yüklenir; ana harita paketini büyütmez.
    const sqlModule = await import("sql.js");
    const initSqlJs = sqlModule.default as unknown as SqlJsFactory;
    return initSqlJs({ locateFile: () => globalThis.__CONNECTTRAIL_SQL_WASM_URL__ || "/sql-wasm.wasm" });
  })().catch(error => {
    sqlPromise = null;
    throw error;
  });
  return sqlPromise;
}

function storedBounds(value: unknown): OfflineBounds | null {
  if (!value || typeof value !== "object" || !("north" in value) || !("south" in value) || !("east" in value) || !("west" in value)) return null;
  const north = Number(value.north), south = Number(value.south), east = Number(value.east), west = Number(value.west);
  return [north, south, east, west].every(Number.isFinite) ? { north, south, east, west } : null;
}

export function readOfflineMbTiles(): OfflineMbTilesMap[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(OFFLINE_MBTILES_STORAGE_KEY) || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    const records: OfflineMbTilesMap[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      if (!("id" in item) || typeof item.id !== "string") continue;
      if (!("fileName" in item) || typeof item.fileName !== "string") continue;
      const style = "style" in item ? normalizeOfflineStyle(item.style) : "map";
      const storage = "storage" in item && item.storage === "native" ? "native" : "browser";
      const minZoom = "minZoom" in item ? Number(item.minZoom) : 0;
      const maxZoom = "maxZoom" in item ? Number(item.maxZoom) : 0;
      records.push({
        id: item.id,
        name: "name" in item ? String(item.name || "MBTiles haritası") : "MBTiles haritası",
        fileName: item.fileName,
        style,
        storage,
        format: "format" in item ? String(item.format || "png") : "png",
        sizeBytes: "sizeBytes" in item ? Number(item.sizeBytes) || 0 : 0,
        tileCount: "tileCount" in item ? Number(item.tileCount) || 0 : 0,
        minZoom: Number.isFinite(minZoom) ? minZoom : 0,
        maxZoom: Number.isFinite(maxZoom) ? maxZoom : 0,
        bounds: "bounds" in item ? storedBounds(item.bounds) : null,
        createdAt: "createdAt" in item ? Number(item.createdAt) || 0 : 0,
      });
    }
    return records.sort((first, second) => second.createdAt - first.createdAt);
  } catch {
    return [];
  }
}

function writeOfflineMbTiles(records: OfflineMbTilesMap[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OFFLINE_MBTILES_STORAGE_KEY, JSON.stringify(records));
  } catch { /* Depolama kotası dolduysa liste bir sonraki açılışta güncellenir. */ }
}

async function writeMbTilesFile(record: OfflineMbTilesMap, bytes: Uint8Array) {
  if (record.storage === "native") {
    const native = await getNativeFilesystem();
    if (!native) throw new Error("MBTiles dosyası yerel depolamaya yazılamadı");
    await native.Filesystem.writeFile({
      path: `${OFFLINE_MBTILES_NATIVE_FOLDER}/${record.fileName}`,
      data: bytesToBase64(bytes),
      directory: native.Directory.Data,
      recursive: true,
    });
    return;
  }
  if (typeof window === "undefined" || typeof caches === "undefined") throw new Error("Bu cihaz MBTiles dosyalarını saklayamıyor");
  const cache = await caches.open(OFFLINE_MBTILES_FILES_CACHE);
  await cache.put(offlineMbTilesCacheKey(window.location.origin, record.id), new Response(copyBytes(bytes), {
    headers: { "content-type": "application/octet-stream" },
  }));
}

async function readMbTilesFile(record: OfflineMbTilesMap): Promise<ArrayBuffer> {
  if (record.storage === "native") {
    const native = await getNativeFilesystem();
    if (!native) throw new Error("MBTiles dosyası yerel depodan okunamadı");
    const file = await native.Filesystem.readFile({
      path: `${OFFLINE_MBTILES_NATIVE_FOLDER}/${record.fileName}`,
      directory: native.Directory.Data,
    });
    const base64 = typeof file.data === "string" ? file.data : await file.data.text();
    return copyBytes(base64ToBytes(base64));
  }
  if (typeof window === "undefined" || typeof caches === "undefined") throw new Error("MBTiles dosyası bulunamadı");
  const cache = await caches.open(OFFLINE_MBTILES_FILES_CACHE);
  const stored = await cache.match(offlineMbTilesCacheKey(window.location.origin, record.id));
  if (!stored) throw new Error("MBTiles dosyası bulunamadı");
  return stored.arrayBuffer();
}

async function deleteMbTilesFile(record: OfflineMbTilesMap) {
  try {
    if (record.storage === "native") {
      const native = await getNativeFilesystem();
      if (!native) return;
      await native.Filesystem.deleteFile({
        path: `${OFFLINE_MBTILES_NATIVE_FOLDER}/${record.fileName}`,
        directory: native.Directory.Data,
      });
      return;
    }
    if (typeof window === "undefined" || typeof caches === "undefined") return;
    const cache = await caches.open(OFFLINE_MBTILES_FILES_CACHE);
    await cache.delete(offlineMbTilesCacheKey(window.location.origin, record.id));
  } catch { /* Dosya zaten silinmiş olabilir. */ }
}

function mbTileContentType(bytes: Uint8Array, format: string) {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (format === "jpg" || format === "jpeg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return "image/png";
}

async function openMbTilesReader(buffer: ArrayBuffer, fileName: string): Promise<MbTilesReader> {
  const SQL = await loadSqlJs();
  let database: Database;
  try {
    database = new SQL.Database(new Uint8Array(buffer));
  } catch {
    throw new Error("MBTiles dosyası SQLite veritabanı olarak açılamadı");
  }
  let closed = false;
  try {
    const schema = database.exec("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = 'tiles'");
    if (!schema.length) throw new Error("Geçersiz MBTiles dosyası · tiles tablosu bulunamadı");
    const metadata: Record<string, string> = {};
    try {
      const rows = database.exec("SELECT name, value FROM metadata")[0]?.values ?? [];
      for (const row of rows) {
        if (typeof row[0] === "string" && row[1] !== null && row[1] !== undefined) metadata[row[0].toLowerCase()] = String(row[1]);
      }
    } catch { /* metadata tablosu zorunlu değil */ }
    const stats = database.exec("SELECT count(*), min(zoom_level), max(zoom_level) FROM tiles")[0]?.values?.[0];
    const tileCount = Number(stats?.[0]) || 0;
    if (!tileCount) throw new Error("MBTiles dosyasında harita döşemesi bulunamadı");
    const rawFormat = (metadata.format || "").toLowerCase();
    const format = rawFormat === "jpeg" ? "jpg" : rawFormat;
    if (format === "pbf" || format === "mvt") throw new Error("Vektör MBTiles (pbf) desteklenmiyor · Raster PNG/JPEG/WebP kullanın");
    const metaMinZoom = Number(metadata.minzoom);
    const metaMaxZoom = Number(metadata.maxzoom);
    const minZoom = Math.max(0, Math.min(20, Number.isFinite(metaMinZoom) ? Math.floor(metaMinZoom) : Number(stats?.[1]) || 0));
    const maxZoom = Math.max(minZoom, Math.min(20, Number.isFinite(metaMaxZoom) ? Math.floor(metaMaxZoom) : Number(stats?.[2]) || minZoom));
    const scheme = metadata.scheme?.toLowerCase() === "xyz" ? "xyz" : "tms";
    let bounds: OfflineBounds | null = null;
    if (metadata.bounds) {
      const parts = metadata.bounds.split(",").map(Number);
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        const [west, south, east, north] = parts;
        bounds = { north, south, east, west };
      }
    }
    const fallbackName = fileName.replace(/\.mbtiles$/i, "");
    const name = (metadata.name || "").trim() || fallbackName || "MBTiles haritası";
    const readTile = (zoom: number, x: number, y: number) => {
      if (closed) return null;
      const row = scheme === "xyz" ? y : 2 ** zoom - 1 - y;
      let statement: Statement | null = null;
      try {
        statement = database.prepare("SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1");
        statement.bind([zoom, x, row]);
        if (!statement.step()) return null;
        const value = statement.get()[0];
        if (!(value instanceof Uint8Array) || !value.length) return null;
        const bytes = value.slice();
        return { bytes, contentType: mbTileContentType(bytes, format) };
      } catch {
        return null;
      } finally {
        statement?.free();
      }
    };
    return {
      meta: { name, format: format || "png", scheme, tileCount, minZoom, maxZoom, bounds },
      readTile,
      close() {
        if (closed) return;
        closed = true;
        database.close();
      },
    };
  } catch (error) {
    if (!closed) {
      closed = true;
      database.close();
    }
    throw error;
  }
}

async function ensureNativeServerSynced() {
  if (!Capacitor.isNativePlatform() || !isNativeOfflineServerSupported()) return;
  while (nativeServerSyncedVersion !== tilesVersion) {
    if (nativeServerSync) {
      await nativeServerSync;
      continue;
    }
    const targetVersion = tilesVersion;
    nativeServerSync = (async () => {
      try {
        const native = await getNativeFilesystem();
        if (!native) return;
        const maps: NativeOfflineTileMap[] = [];
        for (const record of readOfflineMbTiles()) {
          if (record.storage !== "native") continue;
          try {
            const uri = await native.Filesystem.getUri({
              path: `${OFFLINE_MBTILES_NATIVE_FOLDER}/${record.fileName}`,
              directory: native.Directory.Data,
            });
            if (uri?.uri) maps.push({ id: record.id, path: uri.uri, style: record.style, minZoom: record.minZoom, maxZoom: record.maxZoom });
          } catch { /* eksik dosya atlanır */ }
        }
        await syncNativeOfflineMapServer(maps);
      } finally {
        if (targetVersion === tilesVersion) nativeServerSyncedVersion = targetVersion;
        nativeServerSync = null;
      }
    })();
    await nativeServerSync;
  }
}

async function readerFor(record: OfflineMbTilesMap) {
  if (failedReaders.has(record.id)) return null;
  const existing = readers.get(record.id);
  if (existing) {
    try {
      return await existing;
    } catch {
      readers.delete(record.id);
      return null;
    }
  }
  const pending = (async () => {
    const buffer = await readMbTilesFile(record);
    return openMbTilesReader(buffer, record.fileName);
  })();
  readers.set(record.id, pending);
  try {
    return await pending;
  } catch {
    if (readers.get(record.id) === pending) readers.delete(record.id);
    failedReaders.add(record.id);
    return null;
  }
}

export async function importOfflineMbTilesBuffer(buffer: ArrayBuffer, options: { fileName: string; style?: OfflineTileStyle; title?: string }): Promise<OfflineMbTilesMap> {
  if (!buffer || buffer.byteLength === 0) throw new Error("MBTiles dosyası boş");
  if (buffer.byteLength > MAX_MBTILES_BYTES) throw new Error(`MBTiles dosyası çok büyük · En fazla ${formatOfflineBytes(MAX_MBTILES_BYTES)} desteklenir`);
  const native = await getNativeFilesystem();
  const storage = native ? "native" : "browser";
  if (storage === "browser" && (typeof window === "undefined" || typeof caches === "undefined")) throw new Error("Bu cihaz MBTiles dosyalarını saklayamıyor");
  const style = normalizeOfflineStyle(options.style);
  const inputName = (options.fileName || "harita.mbtiles").split(/[\\/]/).pop() || "harita.mbtiles";
  const reader = await openMbTilesReader(buffer, inputName);
  try {
    const id = `mbtiles-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const record: OfflineMbTilesMap = {
      id,
      name: options.title?.trim() || reader.meta.name,
      fileName: `${id}.mbtiles`,
      style,
      storage,
      format: reader.meta.format,
      sizeBytes: buffer.byteLength,
      tileCount: reader.meta.tileCount,
      minZoom: reader.meta.minZoom,
      maxZoom: reader.meta.maxZoom,
      bounds: reader.meta.bounds,
      createdAt: Date.now(),
    };
    await writeMbTilesFile(record, new Uint8Array(buffer));
    writeOfflineMbTiles([record, ...readOfflineMbTiles()]);
    readers.set(id, Promise.resolve(reader));
    notifyOfflineTilesChanged();
    await ensureNativeServerSynced().catch(() => undefined);
    return record;
  } catch (error) {
    reader.close();
    throw error;
  }
}

export async function importOfflineMbTilesFile(file: File, style: OfflineTileStyle): Promise<OfflineMbTilesMap> {
  if (!file) throw new Error("MBTiles dosyası seçilmedi");
  if (file.size === 0) throw new Error("MBTiles dosyası boş");
  if (file.size > MAX_MBTILES_BYTES) throw new Error(`MBTiles dosyası çok büyük · En fazla ${formatOfflineBytes(MAX_MBTILES_BYTES)} desteklenir`);
  const buffer = await file.arrayBuffer();
  return importOfflineMbTilesBuffer(buffer, { fileName: file.name, style });
}

export async function removeOfflineMbTiles(id: string): Promise<void> {
  const records = readOfflineMbTiles();
  const record = records.find(item => item.id === id);
  const pending = readers.get(id);
  readers.delete(id);
  failedReaders.delete(id);
  if (pending) {
    try { (await pending).close(); } catch { /* okuyucu açılmamış olabilir */ }
  }
  revokeObjectUrls(`mbtiles:${id}:`);
  writeOfflineMbTiles(records.filter(item => item.id !== id));
  notifyOfflineTilesChanged();
  await ensureNativeServerSynced().catch(() => undefined);
  if (record) await deleteMbTilesFile(record);
}

export function offlineMbTilesTotalBytes(): number {
  return readOfflineMbTiles().reduce((sum, item) => sum + item.sizeBytes, 0);
}

async function resolveNativeMbTilesTileUrl(style: OfflineTileStyle, zoom: number, x: number, y: number): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return null;
  await ensureNativeServerSynced();
  const state = getNativeOfflineServerState();
  if (!state.running || !state.baseUrl) return null;
  if (zoom < 0 || zoom > 24 || x < 0 || y < 0 || x >= 2 ** zoom || y >= 2 ** zoom) return null;
  const hasMap = readOfflineMbTiles().some(record => record.storage === "native" && record.style === style && zoom >= record.minZoom && zoom <= record.maxZoom);
  const token = currentNativeOfflineServerToken();
  return hasMap && token ? `${state.baseUrl}/tile/${style}/${zoom}/${x}/${y}?token=${encodeURIComponent(token)}` : null;
}

export async function resolveMbTilesTileUrl(styleInput: OfflineTileStyle, zoom: number, x: number, y: number): Promise<string | null> {
  const style = normalizeOfflineStyle(styleInput);
  for (const record of readOfflineMbTiles()) {
    if (record.style !== style || zoom < record.minZoom || zoom > record.maxZoom) continue;
    if (x < 0 || y < 0 || zoom > 22 || x >= 2 ** zoom || y >= 2 ** zoom) continue;
    const reader = await readerFor(record);
    const tile = reader?.readTile(zoom, x, y);
    if (!tile) continue;
    return cacheObjectUrl(`mbtiles:${record.id}:${zoom}/${x}/${y}`, new Blob([copyBytes(tile.bytes)], { type: tile.contentType }));
  }
  return null;
}

async function resolveCachedOfflineTileUrl(style: OfflineTileStyle, zoom: number, x: number, y: number): Promise<string | null> {
  if (typeof window === "undefined" || typeof caches === "undefined") return null;
  // Service worker varsa aynı isteği SW'nin önbellek/çevrimdışı akışına bırak.
  if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) return null;
  const key = offlineTileCacheKey(window.location.origin, style, zoom, x, y);
  for (const cacheName of [OFFLINE_TILE_CACHE, AUTO_TILE_CACHE]) {
    try {
      const cache = await caches.open(cacheName);
      const hit = await cache.match(key);
      if (!hit) continue;
      const blob = await hit.blob();
      if (blob.size) return cacheObjectUrl(`cache:${style}:${zoom}/${x}/${y}`, blob);
    } catch { /* diğer önbellek denenir */ }
  }
  return null;
}

export async function resolveConnectTrailTileUrl(styleInput: OfflineTileStyle, zoom: number, x: number, y: number, highDensity = false): Promise<string> {
  const style = normalizeOfflineStyle(styleInput);
  const nativeTile = await resolveNativeMbTilesTileUrl(style, zoom, x, y);
  if (nativeTile) return nativeTile;
  const mbTile = await resolveMbTilesTileUrl(style, zoom, x, y);
  if (mbTile) return mbTile;
  const cached = await resolveCachedOfflineTileUrl(style, zoom, x, y);
  if (cached) return cached;
  return offlineTileApiUrl(style, zoom, x, y, highDensity);
}
