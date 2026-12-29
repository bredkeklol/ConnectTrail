import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  AUTO_TILE_CACHE,
  OFFLINE_AVERAGE_TILE_BYTES,
  OFFLINE_TILE_CACHE,
  downloadOfflineArea,
  estimateOfflineSelection,
  formatOfflineBytes,
  normalizeOfflineStyle,
  offlineAreaKeysCacheKey,
  offlineRoutePointFromWorld,
  offlineTileApiUrl,
  offlineTileCacheKey,
  offlineTileWorldPoint,
  offlineTilesForSelection,
  offlineViewBounds,
  readOfflineAreas,
  removeOfflineArea,
} from "../app/offline-maps.ts";

function createCacheStorage() {
  const stores = new Map();
  const keyOf = (key) => typeof key === "string" ? key : key.url;
  return {
    stores,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(key) {
          const value = store.get(keyOf(key));
          return value ? value.clone() : undefined;
        },
        async put(key, response) { store.set(keyOf(key), response.clone()); },
        async delete(key) { return store.delete(keyOf(key)); },
        async keys() { return [...store.keys()].map(url => ({ url })); },
      };
    },
    async delete(name) { return stores.delete(name); },
    async keys() { return [...stores.keys()]; },
  };
}

function createLocalStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

function loadServiceWorker(fetchImpl) {
  const listeners = {};
  const cacheStorage = createCacheStorage();
  const self = {
    location: { origin: "https://app.example" },
    addEventListener(type, listener) { listeners[type] = listener; },
    skipWaiting() { return Promise.resolve(); },
    clients: { claim() { return Promise.resolve(); } },
  };
  vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    self,
    caches: cacheStorage,
    fetch: (...args) => fetchImpl(...args),
    Response,
    URL,
    console,
  });
  const dispatch = (request) => {
    let responsePromise;
    listeners.fetch({
      request,
      respondWith(promise) { responsePromise = promise; },
      waitUntil() {},
    });
    return responsePromise;
  };
  return { cacheStorage, dispatch, listeners };
}

function fakeRequest(url, { mode = "cors", headers = {} } = {}) {
  const entries = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)]));
  return { url, method: "GET", mode, headers: { get(key) { return entries.get(key.toLowerCase()) ?? null; } } };
}

test("tile URLs match the service worker cache key regardless of retina scale", () => {
  const url = offlineTileApiUrl("map", 16, 38045, 24567, true);
  assert.equal(url, "/api/map-tile?z=16&x=38045&y=24567&style=map&scale=2");
  const parsed = new URL(url, "https://connecttrail.example");
  const key = offlineTileCacheKey("https://connecttrail.example/", "map", 16, 38045, 24567);
  assert.equal(key, "https://connecttrail.example/api/map-tile?z=16&x=38045&y=24567&style=map");
  assert.equal(`${parsed.origin}${parsed.pathname}?z=${parsed.searchParams.get("z")}&x=${parsed.searchParams.get("x")}&y=${parsed.searchParams.get("y")}&style=${parsed.searchParams.get("style")}`, key);
});

test("styles normalize to the three offline tile layers", () => {
  assert.equal(normalizeOfflineStyle("satellite"), "satellite");
  assert.equal(normalizeOfflineStyle("terrain"), "terrain");
  assert.equal(normalizeOfflineStyle("standard"), "map");
  assert.equal(normalizeOfflineStyle("offline"), "map");
  assert.equal(normalizeOfflineStyle(undefined), "map");
});

test("Web Mercator world conversion round-trips a hiking coordinate", () => {
  const point = { lat: 41.0082, lon: 28.9784 };
  const world = offlineTileWorldPoint(point.lat, point.lon, 16);
  const roundTrip = offlineRoutePointFromWorld(world.x, world.y, 16);
  assert.ok(Math.abs(roundTrip.lat - point.lat) < 1e-9);
  assert.ok(Math.abs(roundTrip.lon - point.lon) < 1e-9);
  const zoom16 = offlineTilesForSelection({
    style: "map",
    minZoom: 16,
    maxZoom: 16,
    bounds: { north: 41.02, south: 41.0, west: 28.96, east: 29.0 },
  });
  assert.ok(zoom16.length > 0);
  for (const tile of zoom16) {
    assert.ok(tile.x >= 0 && tile.x < 2 ** tile.z);
    assert.ok(tile.y >= 0 && tile.y < 2 ** tile.z);
  }
});

test("view bounds produce tiles for every requested zoom level", () => {
  const bounds = offlineViewBounds({ lat: 41.0082, lon: 28.9784 }, 14, 390, 700);
  assert.ok(bounds.north > 41.0082 && bounds.south < 41.0082);
  assert.ok(bounds.east > 28.9784 && bounds.west < 28.9784);
  const tiles = offlineTilesForSelection({ style: "satellite", minZoom: 12, maxZoom: 16, bounds });
  const zooms = new Set(tiles.map(tile => tile.z));
  assert.deepEqual([...zooms].sort((a, b) => a - b), [12, 13, 14, 15, 16]);
  const estimate = estimateOfflineSelection({ style: "satellite", minZoom: 12, maxZoom: 16, bounds });
  assert.equal(estimate.count, tiles.length);
  assert.equal(estimate.bytes, tiles.length * OFFLINE_AVERAGE_TILE_BYTES.satellite);
});

test("route corridor downloading skips tiles far from the polyline", () => {
  const route = [
    { lat: 41.0, lon: 29.0 },
    { lat: 41.03, lon: 29.06 },
  ];
  const selected = offlineTilesForSelection({ style: "map", minZoom: 16, maxZoom: 16, points: route, bufferMeters: 1500 });
  const { north, south, east, west } = offlineViewBounds({ lat: 41.015, lon: 29.03 }, 16, 100000, 100000);
  const fullBox = offlineTilesForSelection({ style: "map", minZoom: 16, maxZoom: 16, bounds: { north, south, east, west } });
  assert.ok(selected.length > 0);
  assert.ok(selected.length < fullBox.length, "corridor should be smaller than the whole bounding box");
  for (const tile of selected) {
    const center = offlineRoutePointFromWorld((tile.x + 0.5) * 256, (tile.y + 0.5) * 256, 16);
    assert.ok(center.lat > 40.97 && center.lat < 41.06);
    assert.ok(center.lon > 28.97 && center.lon < 29.09);
  }
});

test("offline map sizes format in KB and MB", () => {
  assert.equal(formatOfflineBytes(0), "0 KB");
  assert.match(formatOfflineBytes(1536), /KB$/);
  assert.match(formatOfflineBytes(5 * 1024 * 1024), /MB$/);
});

test("service worker uses the same offline tile cache and handles map tiles", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.ok(sw.includes(OFFLINE_TILE_CACHE));
  assert.ok(sw.includes("/api/map-tile"));
  assert.ok(sw.includes("x-connecttrail-offline-download"));
  assert.match(sw, /addEventListener\("fetch"/);
});

test("service worker caches viewed tiles and serves them without network", async () => {
  let online = true;
  const { cacheStorage, dispatch } = loadServiceWorker(async () => {
    if (!online) throw new TypeError("Failed to fetch");
    return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } });
  });
  const retinaRequest = () => fakeRequest("https://app.example/api/map-tile?z=16&x=1&y=2&style=map&scale=2");
  const first = await dispatch(retinaRequest());
  assert.equal(first.status, 200);
  const autoStore = cacheStorage.stores.get(AUTO_TILE_CACHE);
  assert.ok(autoStore.has("https://app.example/api/map-tile?z=16&x=1&y=2&style=map"), "tile is cached under the scale-less canonical key");

  online = false;
  const offlineHit = await dispatch(retinaRequest());
  assert.equal(offlineHit.status, 200);
  assert.equal(offlineHit.headers.get("content-type"), "image/png");

  const missing = await dispatch(fakeRequest("https://app.example/api/map-tile?z=16&x=9&y=9&style=satellite"));
  assert.equal(missing.status, 200);
  assert.match(missing.headers.get("content-type"), /image\/svg\+xml/);
});

test("service worker caches the sql.js wasm asset for offline MBTiles use", async () => {
  let online = true;
  const { cacheStorage, dispatch } = loadServiceWorker(async () => {
    if (!online) throw new TypeError("Failed to fetch");
    const response = new Response(new Uint8Array([0, 97, 115, 109]), { status: 200, headers: { "content-type": "application/wasm" } });
    Object.defineProperty(response, "type", { value: "basic" });
    return response;
  });
  const wasmRequest = () => fakeRequest("https://app.example/sql-wasm.wasm");
  assert.equal((await dispatch(wasmRequest())).status, 200);
  const shell = cacheStorage.stores.get("connecttrail-shell-v1");
  assert.ok(shell.has("https://app.example/sql-wasm.wasm"));
  online = false;
  const offlineHit = await dispatch(wasmRequest());
  assert.equal(offlineHit.status, 200);
  assert.equal(offlineHit.headers.get("content-type"), "application/wasm");
});

test("service worker bypasses cache for explicit offline downloads", async () => {
  const { cacheStorage, dispatch } = loadServiceWorker(async () =>
    new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } }));
  const download = await dispatch(fakeRequest("https://app.example/api/map-tile?z=15&x=4&y=5&style=terrain", {
    headers: { "x-connecttrail-offline-download": "1" },
  }));
  assert.equal(download.status, 200);
  assert.equal(cacheStorage.stores.get(AUTO_TILE_CACHE)?.has("https://app.example/api/map-tile?z=15&x=4&y=5&style=terrain") ?? false, false);
});

test("service worker precaches the app shell and its assets on install", async () => {
  const { cacheStorage, listeners } = loadServiceWorker(async (request) => {
    const url = typeof request === "string" ? request : request.url;
    if (url === "https://app.example/") {
      return new Response(
        '<html><head><link rel="stylesheet" href="/assets/app.css"><link rel="modulepreload" href="/assets/app.js"></head><body>ConnectTrail</body></html>',
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    if (url.endsWith("/assets/app.css")) {
      return new Response(".offline-map-modal{background:url(/brand/bg.png)}", { status: 200, headers: { "content-type": "text/css" } });
    }
    return new Response("ok", { status: 200, headers: { "content-type": "application/octet-stream" } });
  });
  let installPromise;
  listeners.install({ waitUntil(promise) { installPromise = promise; } });
  await installPromise;
  const shell = cacheStorage.stores.get("connecttrail-shell-v1");
  assert.ok(shell.has("https://app.example/"));
  assert.ok(shell.has("https://app.example/assets/app.js"));
  assert.ok(shell.has("https://app.example/assets/app.css"));
  assert.ok(shell.has("https://app.example/brand/bg.png"));
});

test("service worker keeps the app shell for offline navigation", async () => {
  let online = true;
  const { dispatch } = loadServiceWorker(async () => {
    if (!online) throw new TypeError("Failed to fetch");
    return new Response("<html><body>ConnectTrail</body></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  });
  const page = await dispatch(fakeRequest("https://app.example/", { mode: "navigate" }));
  assert.equal(page.status, 200);
  online = false;
  const offlinePage = await dispatch(fakeRequest("https://app.example/", { mode: "navigate" }));
  assert.equal(offlinePage.status, 200);
  assert.match(await offlinePage.text(), /ConnectTrail/);
});

test("downloadOfflineArea stores tiles, metadata and removes them cleanly", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const originalWindow = globalThis.window;
  const cacheStorage = createCacheStorage();
  const localStorage = createLocalStorage();
  let requests = 0;
  globalThis.caches = cacheStorage;
  globalThis.window = { location: { origin: "https://app.example" }, localStorage };
  globalThis.fetch = async (url) => {
    requests++;
    assert.match(String(url), /^\/api\/map-tile\?z=10&x=\d+&y=\d+&style=map$/);
    return new Response(new Uint8Array(120), { status: 200, headers: { "content-type": "image/png" } });
  };
  try {
    const progress = [];
    const area = await downloadOfflineArea(
      { style: "map", minZoom: 10, maxZoom: 10, bounds: { north: 41.02, south: 41.0, west: 29.0, east: 29.01 }, name: "Test alanı" },
      update => progress.push(update),
    );
    assert.equal(area.name, "Test alanı");
    assert.ok(area.tileCount >= 1);
    assert.equal(area.bytes, area.tileCount * 120);
    assert.equal(requests, area.tileCount);
    assert.equal(progress.at(-1).completed, area.tileCount);
    assert.deepEqual(readOfflineAreas().map(item => item.id), [area.id]);

    const offlineStore = cacheStorage.stores.get(OFFLINE_TILE_CACHE);
    const keyList = offlineStore.get(offlineAreaKeysCacheKey("https://app.example", area.id));
    const keys = await keyList.clone().json();
    assert.equal(keys.length, area.tileCount);
    const [zoom, x, y] = keys[0].split("/").map(Number);
    assert.ok(offlineStore.has(offlineTileCacheKey("https://app.example", "map", zoom, x, y)));

    await removeOfflineArea(area.id);
    assert.deepEqual(readOfflineAreas(), []);
    assert.equal(offlineStore.has(offlineTileCacheKey("https://app.example", "map", zoom, x, y)), false);
    assert.equal(offlineStore.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
    globalThis.window = originalWindow;
  }
});

test("removing one overlapping offline area keeps tiles used by another", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const originalWindow = globalThis.window;
  const cacheStorage = createCacheStorage();
  const localStorage = createLocalStorage();
  globalThis.caches = cacheStorage;
  globalThis.window = { location: { origin: "https://app.example" }, localStorage };
  globalThis.fetch = async () => new Response(new Uint8Array(80), { status: 200, headers: { "content-type": "image/png" } });
  try {
    const bounds = { north: 41.02, south: 41.0, west: 29.0, east: 29.01 };
    const first = await downloadOfflineArea({ style: "map", minZoom: 10, maxZoom: 10, bounds, name: "Alan 1" });
    const second = await downloadOfflineArea({ style: "map", minZoom: 10, maxZoom: 10, bounds, name: "Alan 2" });
    const store = cacheStorage.stores.get(OFFLINE_TILE_CACHE);
    const keys = await store.get(offlineAreaKeysCacheKey("https://app.example", second.id)).clone().json();
    const [zoom, x, y] = keys[0].split("/").map(Number);
    const tileKey = offlineTileCacheKey("https://app.example", "map", zoom, x, y);
    assert.ok(store.has(tileKey));

    await removeOfflineArea(first.id);
    assert.ok(store.has(tileKey), "shared tile survives while the second area still references it");
    await removeOfflineArea(second.id);
    assert.equal(store.has(tileKey), false);
    assert.equal(store.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
    globalThis.window = originalWindow;
  }
});

test("failed or cancelled downloads roll back partially cached tiles", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const originalWindow = globalThis.window;
  const cacheStorage = createCacheStorage();
  const localStorage = createLocalStorage();
  globalThis.caches = cacheStorage;
  globalThis.window = { location: { origin: "https://app.example" }, localStorage };

  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return new Response(new Uint8Array(90), { status: 200, headers: { "content-type": "image/png" } });
    return new Response("forbidden", { status: 401, headers: { "content-type": "text/plain" } });
  };
  try {
    await assert.rejects(
      () => downloadOfflineArea({
        style: "map",
        minZoom: 10,
        maxZoom: 10,
        bounds: { north: 41.1, south: 41.0, west: 29.0, east: 29.5 },
      }),
      /indirilemedi|yanıt verdi/,
    );
    assert.equal(cacheStorage.stores.get(OFFLINE_TILE_CACHE)?.size ?? 0, 0);
    assert.deepEqual(readOfflineAreas(), []);

    globalThis.fetch = async () => new Response(new Uint8Array(90), { status: 200, headers: { "content-type": "image/png" } });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => downloadOfflineArea({
        style: "map",
        minZoom: 10,
        maxZoom: 10,
        bounds: { north: 41.02, south: 41.0, west: 29.0, east: 29.01 },
      }, undefined, controller.signal),
      error => error?.name === "AbortError",
    );
    assert.equal(cacheStorage.stores.get(OFFLINE_TILE_CACHE)?.size ?? 0, 0);
    assert.deepEqual(readOfflineAreas(), []);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
    globalThis.window = originalWindow;
  }
});
