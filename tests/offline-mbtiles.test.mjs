import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OFFLINE_MBTILES_FILES_CACHE,
  OFFLINE_MBTILES_STORAGE_KEY,
  importOfflineMbTilesBuffer,
  offlineMbTilesCacheKey,
  offlineMbTilesTotalBytes,
  readOfflineMbTiles,
  removeOfflineMbTiles,
  resolveConnectTrailTileUrl,
  resolveMbTilesTileUrl,
  setOfflineMbTilesNativeFilesystemLoader,
} from "../app/offline-mbtiles.ts";
import { AUTO_TILE_CACHE, OFFLINE_TILE_CACHE, offlineTileCacheKey } from "../app/offline-maps.ts";
import { Capacitor } from "@capacitor/core";
import { getNativeOfflineServerState, setNativeOfflineServerBridgeForTests } from "../app/native-offline-server.ts";

globalThis.__CONNECTTRAIL_SQL_WASM_URL__ = fileURLToPath(new URL("../public/sql-wasm.wasm", import.meta.url));
const originalIsNativePlatform = Capacitor.isNativePlatform;

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const ORIGIN = "https://app.example";

function buildMbTiles({ metadata = {}, tiles = [], createTilesTable = true } = {}) {
  // node:sqlite has no DatabaseSync#serialize() before Node 22.14, so build the fixture on disk.
  const directory = mkdtempSync(join(tmpdir(), "connecttrail-mbtiles-"));
  const file = join(directory, "fixture.mbtiles");
  let database;
  try {
    database = new DatabaseSync(file);
    database.exec("CREATE TABLE metadata (name TEXT, value TEXT)");
    if (createTilesTable) {
      database.exec("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)");
    }
    const insertMetadata = database.prepare("INSERT INTO metadata (name, value) VALUES (?, ?)");
    for (const [name, value] of Object.entries(metadata)) insertMetadata.run(name, String(value));
    if (createTilesTable) {
      const insertTile = database.prepare("INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)");
      for (const tile of tiles) insertTile.run(tile.z, tile.x, tile.row, tile.bytes);
    }
    database.close();
    database = undefined;
    const bytes = readFileSync(file);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  } finally {
    database?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function defaultMetadata(overrides = {}) {
  return {
    name: "Çamlıca Test Haritası",
    format: "png",
    minzoom: "10",
    maxzoom: "12",
    bounds: "28.8,40.9,29.2,41.1",
    ...overrides,
  };
}

function createCacheStorage() {
  const stores = new Map();
  return {
    stores,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(key) {
          const value = store.get(typeof key === "string" ? key : key.url);
          return value ? value.clone() : undefined;
        },
        async put(key, response) { store.set(typeof key === "string" ? key : key.url, response.clone()); },
        async delete(key) { return store.delete(typeof key === "string" ? key : key.url); },
        async keys() { return [...store.keys()].map(url => ({ url })); },
      };
    },
    async delete(name) { return stores.delete(name); },
    async keys() { return [...stores.keys()]; },
  };
}

let env;

beforeEach(() => {
  const values = new Map();
  env = {
    cacheStorage: createCacheStorage(),
    localStorage: {
      getItem: key => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: key => values.delete(key),
      values,
    },
  };
  globalThis.caches = env.cacheStorage;
  globalThis.window = { location: { origin: ORIGIN }, localStorage: env.localStorage };
  Object.defineProperty(globalThis, "navigator", { value: { serviceWorker: { controller: null } }, configurable: true });
});

afterEach(() => {
  setOfflineMbTilesNativeFilesystemLoader(null);
  setNativeOfflineServerBridgeForTests(null);
  Capacitor.isNativePlatform = originalIsNativePlatform;
  delete globalThis.caches;
  delete globalThis.window;
  Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true });
});

test("imports an MBTiles file, reads metadata and persists the file in CacheStorage", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "camlıca.mbtiles", style: "map" });
  assert.equal(record.name, "Çamlıca Test Haritası");
  assert.equal(record.style, "map");
  assert.equal(record.storage, "browser");
  assert.equal(record.format, "png");
  assert.equal(record.tileCount, 1);
  assert.equal(record.minZoom, 10);
  assert.equal(record.maxZoom, 12);
  assert.equal(record.sizeBytes, fixture.byteLength);
  assert.deepEqual(record.bounds, { north: 41.1, south: 40.9, east: 29.2, west: 28.8 });

  const storedMetadata = JSON.parse(env.localStorage.getItem(OFFLINE_MBTILES_STORAGE_KEY));
  assert.equal(storedMetadata.length, 1);
  assert.equal(storedMetadata[0].id, record.id);
  assert.deepEqual(readOfflineMbTiles().map(item => item.id), [record.id]);
  assert.equal(offlineMbTilesTotalBytes(), fixture.byteLength);

  const files = env.cacheStorage.stores.get(OFFLINE_MBTILES_FILES_CACHE);
  assert.ok(files.has(offlineMbTilesCacheKey(ORIGIN, record.id)));
  const savedBytes = new Uint8Array(await (await files.get(offlineMbTilesCacheKey(ORIGIN, record.id)).clone().arrayBuffer()));
  assert.deepEqual(savedBytes, new Uint8Array(fixture));
});

test("serves MBTiles tiles using TMS row conversion and falls back for missing tiles", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "camlıca.mbtiles", style: "map" });

  const url = await resolveMbTilesTileUrl("map", 10, 570, 391);
  assert.match(url, /^blob:/);
  const response = await fetch(url);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG_BYTES);

  assert.equal(await resolveMbTilesTileUrl("map", 10, 570, 392), null);
  assert.equal(await resolveMbTilesTileUrl("satellite", 10, 570, 391), null);
  assert.equal(await resolveMbTilesTileUrl("map", 9, 570, 391), null);
  assert.match(await resolveConnectTrailTileUrl("map", 10, 570, 392), /^\/api\/map-tile\?z=10&x=570&y=392&style=map$/);

  await removeOfflineMbTiles(record.id);
});

test("supports MBTiles files whose metadata declares xyz row scheme", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata({ scheme: "xyz" }),
    tiles: [{ z: 10, x: 570, row: 391, bytes: PNG_BYTES }],
  });
  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "xyz.mbtiles", style: "terrain" });
  assert.ok(await resolveMbTilesTileUrl("terrain", 10, 570, 391));
  assert.equal(await resolveMbTilesTileUrl("terrain", 10, 570, 632), null);
  await removeOfflineMbTiles(record.id);
});

test("deleting an MBTiles map removes its file, metadata and tile access", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "sil.mbtiles", style: "map" });
  const tileUrl = await resolveMbTilesTileUrl("map", 10, 570, 391);
  assert.ok(tileUrl);

  await removeOfflineMbTiles(record.id);
  assert.deepEqual(readOfflineMbTiles(), []);
  assert.equal(offlineMbTilesTotalBytes(), 0);
  const files = env.cacheStorage.stores.get(OFFLINE_MBTILES_FILES_CACHE);
  assert.equal(files.has(offlineMbTilesCacheKey(ORIGIN, record.id)), false);
  assert.equal(await resolveMbTilesTileUrl("map", 10, 570, 391), null);
  await assert.rejects(() => fetch(tileUrl), /URL|fetch|invalid/i);
});

test("rejects vector pbf, empty and schema-less MBTiles files", async () => {
  await assert.rejects(
    () => importOfflineMbTilesBuffer(new ArrayBuffer(0), { fileName: "empty.mbtiles" }),
    /boş/,
  );
  const vector = buildMbTiles({
    metadata: defaultMetadata({ format: "pbf" }),
    tiles: [{ z: 10, x: 1, row: 1, bytes: PNG_BYTES }],
  });
  await assert.rejects(() => importOfflineMbTilesBuffer(vector, { fileName: "vector.mbtiles" }), /Vektör MBTiles/);
  const missingTiles = buildMbTiles({ metadata: defaultMetadata(), createTilesTable: false });
  await assert.rejects(() => importOfflineMbTilesBuffer(missingTiles, { fileName: "broken.mbtiles" }), /tiles tablosu/);
  const emptyTiles = buildMbTiles({ metadata: defaultMetadata(), tiles: [] });
  await assert.rejects(() => importOfflineMbTilesBuffer(emptyTiles, { fileName: "empty-tiles.mbtiles" }), /döşemesi bulunamadı/);
  assert.deepEqual(readOfflineMbTiles(), []);
});

test("uses Capacitor Filesystem data directory on native platforms", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const nativeFiles = new Map();
  const calls = [];
  setOfflineMbTilesNativeFilesystemLoader(async () => ({
    Directory: { Data: "DATA" },
    Filesystem: {
      async writeFile(options) { calls.push(["write", options.path, options.directory]); nativeFiles.set(options.path, options.data); },
      async readFile(options) { calls.push(["read", options.path, options.directory]); return { data: nativeFiles.get(options.path) }; },
      async deleteFile(options) { calls.push(["delete", options.path, options.directory]); nativeFiles.delete(options.path); },
    },
  }));
  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "yerel.mbtiles", style: "map" });
  assert.equal(record.storage, "native");
  const path = `ConnectTrail/Maps/${record.fileName}`;
  assert.equal(nativeFiles.has(path), true);
  assert.deepEqual(calls[0], ["write", path, "DATA"]);
  assert.deepEqual(Buffer.from(nativeFiles.get(path), "base64"), Buffer.from(new Uint8Array(fixture)));
  assert.ok(await resolveMbTilesTileUrl("map", 10, 570, 391));

  await removeOfflineMbTiles(record.id);
  assert.equal(nativeFiles.has(path), false);
  assert.deepEqual(calls.at(-1), ["delete", path, "DATA"]);
  assert.deepEqual(readOfflineMbTiles(), []);
});

test("restores a persisted native MBTiles file lazily on first tile request", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const path = "ConnectTrail/Maps/mbtiles-persisted.mbtiles";
  const base64 = Buffer.from(new Uint8Array(fixture)).toString("base64");
  const reads = [];
  setOfflineMbTilesNativeFilesystemLoader(async () => ({
    Directory: { Data: "DATA" },
    Filesystem: {
      async writeFile() { throw new Error("write not expected"); },
      async readFile(options) { reads.push(options.path); return { data: base64 }; },
      async deleteFile() {},
    },
  }));
  env.localStorage.setItem(OFFLINE_MBTILES_STORAGE_KEY, JSON.stringify([{
    id: "mbtiles-persisted",
    name: "Kalıcı Harita",
    fileName: "mbtiles-persisted.mbtiles",
    style: "map",
    storage: "native",
    format: "png",
    sizeBytes: fixture.byteLength,
    tileCount: 1,
    minZoom: 10,
    maxZoom: 10,
    bounds: null,
    createdAt: 123,
  }]));
  assert.equal(reads.length, 0);
  const url = await resolveConnectTrailTileUrl("map", 10, 570, 391);
  assert.match(url, /^blob:/);
  assert.deepEqual(new Uint8Array(await (await fetch(url)).arrayBuffer()), PNG_BYTES);
  assert.deepEqual(reads, [path]);
  await removeOfflineMbTiles("mbtiles-persisted");
});

test("serves native MBTiles through the local HTTP server plugin and stops it on removal", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const nativeFiles = new Map();
  const started = [];
  let stopped = 0;
  Capacitor.isNativePlatform = () => true;
  setNativeOfflineServerBridgeForTests({
    async start(options) {
      started.push(options);
      return { baseUrl: "http://127.0.0.1:45678", port: 45678, maps: options.maps.length };
    },
    async stop() { stopped++; },
  });
  setOfflineMbTilesNativeFilesystemLoader(async () => ({
    Directory: { Data: "DATA" },
    Filesystem: {
      async writeFile(options) { nativeFiles.set(options.path, options.data); },
      async readFile(options) { return { data: nativeFiles.get(options.path) }; },
      async deleteFile(options) { nativeFiles.delete(options.path); },
      async getUri(options) {
        if (!nativeFiles.has(options.path)) throw new Error("missing");
        return { uri: `file:///data/user/0/app/files/${options.path}` };
      },
    },
  }));

  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "sunucu.mbtiles", style: "map" });
  assert.equal(record.storage, "native");
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].maps, [{
    id: record.id,
    path: `file:///data/user/0/app/files/ConnectTrail/Maps/${record.fileName}`,
    style: "map",
    minZoom: 10,
    maxZoom: 12,
  }]);
  assert.equal(started[0].port, 0);
  assert.deepEqual(getNativeOfflineServerState(), {
    running: true,
    baseUrl: "http://127.0.0.1:45678",
    port: 45678,
    maps: 1,
    lastError: "",
  });

  const nativeTileUrl = await resolveConnectTrailTileUrl("map", 10, 570, 391);
  const parsedNativeTileUrl = new URL(nativeTileUrl);
  assert.equal(parsedNativeTileUrl.origin, "http://127.0.0.1:45678");
  assert.equal(parsedNativeTileUrl.pathname, "/tile/map/10/570/391");
  assert.ok((parsedNativeTileUrl.searchParams.get("token") || "").length >= 32);
  assert.equal(started[0].token, parsedNativeTileUrl.searchParams.get("token"));
  assert.equal(await resolveConnectTrailTileUrl("satellite", 10, 570, 391), "/api/map-tile?z=10&x=570&y=391&style=satellite");
  assert.equal(started.length, 1, "tile resolution reuses the running server without restarting it");

  await removeOfflineMbTiles(record.id);
  assert.equal(stopped, 1);
  assert.equal(getNativeOfflineServerState().running, false);
  assert.deepEqual(readOfflineMbTiles(), []);
  assert.equal(nativeFiles.size, 0);
});

test("falls back to WebAssembly MBTiles when the native local server cannot start", async () => {
  const fixture = buildMbTiles({
    metadata: defaultMetadata(),
    tiles: [{ z: 10, x: 570, row: 632, bytes: PNG_BYTES }],
  });
  const nativeFiles = new Map();
  Capacitor.isNativePlatform = () => true;
  setNativeOfflineServerBridgeForTests({
    async start() { throw new Error("port unavailable"); },
    async stop() {},
  });
  setOfflineMbTilesNativeFilesystemLoader(async () => ({
    Directory: { Data: "DATA" },
    Filesystem: {
      async writeFile(options) { nativeFiles.set(options.path, options.data); },
      async readFile(options) { return { data: nativeFiles.get(options.path) }; },
      async deleteFile(options) { nativeFiles.delete(options.path); },
      async getUri(options) { return { uri: `file:///data/${options.path}` }; },
    },
  }));

  const record = await importOfflineMbTilesBuffer(fixture, { fileName: "yedek.mbtiles", style: "map" });
  assert.equal(getNativeOfflineServerState().running, false);
  assert.match(getNativeOfflineServerState().lastError, /port unavailable/);
  const url = await resolveConnectTrailTileUrl("map", 10, 570, 391);
  assert.match(url, /^blob:/);
  assert.deepEqual(new Uint8Array(await (await fetch(url)).arrayBuffer()), PNG_BYTES);
  await removeOfflineMbTiles(record.id);
});

test("resolves cached offline tiles without a controlling service worker", async () => {
  const cache = await env.cacheStorage.open(OFFLINE_TILE_CACHE);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  await cache.put(offlineTileCacheKey(ORIGIN, "map", 10, 1, 2), new Response(bytes, { headers: { "content-type": "image/png" } }));
  const autoCache = await env.cacheStorage.open(AUTO_TILE_CACHE);
  await autoCache.put(offlineTileCacheKey(ORIGIN, "terrain", 11, 5, 6), new Response(bytes, { headers: { "content-type": "image/png" } }));

  const mapUrl = await resolveConnectTrailTileUrl("map", 10, 1, 2);
  assert.match(mapUrl, /^blob:/);
  assert.deepEqual(new Uint8Array(await (await fetch(mapUrl)).arrayBuffer()), bytes);
  assert.match(await resolveConnectTrailTileUrl("terrain", 11, 5, 6), /^blob:/);
  assert.equal(await resolveConnectTrailTileUrl("map", 10, 9, 9), "/api/map-tile?z=10&x=9&y=9&style=map");

  globalThis.navigator.serviceWorker.controller = {};
  assert.equal(await resolveConnectTrailTileUrl("map", 10, 1, 2), "/api/map-tile?z=10&x=1&y=2&style=map");
});
