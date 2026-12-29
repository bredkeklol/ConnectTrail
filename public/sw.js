/* ConnectTrail service worker: offline map tiles, app shell and static assets. */
const OFFLINE_TILE_CACHE = "connecttrail-offline-tiles-v1";
const AUTO_TILE_CACHE = "connecttrail-auto-tiles-v1";
const SHELL_CACHE = "connecttrail-shell-v1";
const AUTO_TILE_LIMIT = 1200;
const SHELL_ASSET_LIMIT = 400;
const TILE_PATH = "/api/map-tile";
const OFFLINE_DOWNLOAD_HEADER = "x-connecttrail-offline-download";
const OFFLINE_TILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">' +
  '<rect width="256" height="256" fill="#dce6dc"/>' +
  '<path d="M0 128h256M128 0v256" stroke="#c5d4c8" stroke-width="2"/>' +
  '<text x="128" y="136" text-anchor="middle" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#7a8d82">Çevrimdışı</text>' +
  "</svg>";

const PRECACHE_ASSET_LIMIT = 80;

function precacheAssetUrls(html) {
  const urls = new Set();
  const pattern = /(?:src|href)="(\/[^"#]+\.(?:js|mjs|css|woff2?|png|jpe?g|webp|svg))(?:\?[^"]*)?"/g;
  let match;
  while ((match = pattern.exec(html)) && urls.size < PRECACHE_ASSET_LIMIT) urls.add(match[1]);
  return [...urls];
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const origin = self.location.origin;
  const shellUrl = `${origin}/`;
  const shellResponse = await fetch(shellUrl, { cache: "no-store" });
  if (!shellResponse.ok) return;
  const contentType = (shellResponse.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) return;
  const html = await shellResponse.clone().text();
  await cache.put(shellUrl, shellResponse);
  const extraPaths = new Set();
  await Promise.all(precacheAssetUrls(html).map(async (path) => {
    try {
      const response = await fetch(`${origin}${path}`);
      if (!response.ok) return;
      await cache.put(`${origin}${path}`, response.clone());
      if (path.endsWith(".css")) {
        const css = await response.text();
        const urlPattern = /url\((["']?)(\/[^"')]+)\1\)/g;
        let match;
        while ((match = urlPattern.exec(css))) extraPaths.add(match[2]);
      }
    } catch { /* tek bir varlık önbelleğe alınamazsa diğerleri devam eder */ }
  }));
  await Promise.all([...extraPaths].slice(0, 30).map(async (path) => {
    try {
      const response = await fetch(`${origin}${path}`);
      if (response.ok) await cache.put(`${origin}${path}`, response);
    } catch { /* yoksay */ }
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try { await precacheShell(); } catch { /* çevrimdışı kurulumda atlanır */ }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys
        .filter((key) => {
          if (key.startsWith("connecttrail-shell-")) return key !== SHELL_CACHE;
          if (key.startsWith("connecttrail-auto-tiles-")) return key !== AUTO_TILE_CACHE;
          if (key.startsWith("connecttrail-offline-tiles-")) return key !== OFFLINE_TILE_CACHE;
          return false;
        })
        .map((key) => caches.delete(key)));
    } catch { /* eski önbellekler kalabilir */ }
    await self.clients.claim();
  })());
});

function canonicalTileKey(url) {
  const z = url.searchParams.get("z") || "";
  const x = url.searchParams.get("x") || "";
  const y = url.searchParams.get("y") || "";
  const rawStyle = url.searchParams.get("style") || "map";
  const style = rawStyle === "satellite" || rawStyle === "terrain" ? rawStyle : "map";
  return `${self.location.origin}${TILE_PATH}?z=${z}&x=${x}&y=${y}&style=${style}`;
}

function offlinePlaceholder() {
  return new Response(OFFLINE_TILE_SVG, {
    status: 200,
    headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" },
  });
}

async function matchCachedTile(key) {
  const offline = await caches.open(OFFLINE_TILE_CACHE);
  const downloaded = await offline.match(key);
  if (downloaded) return downloaded;
  const auto = await caches.open(AUTO_TILE_CACHE);
  return auto.match(key);
}

async function storeAutoTile(key, response) {
  try {
    const offline = await caches.open(OFFLINE_TILE_CACHE);
    if (await offline.match(key)) return;
    const auto = await caches.open(AUTO_TILE_CACHE);
    await auto.put(key, response);
    const keys = await auto.keys();
    if (keys.length > AUTO_TILE_LIMIT) {
      await Promise.all(keys.slice(0, keys.length - AUTO_TILE_LIMIT).map((entry) => auto.delete(entry)));
    }
  } catch { /* kota doluysa harita görüntülenmeye devam eder */ }
}

async function handleTileRequest(request, url) {
  const download = request.headers.get(OFFLINE_DOWNLOAD_HEADER) === "1";
  if (download) {
    try {
      return await fetch(request);
    } catch {
      return new Response(JSON.stringify({ error: "offline" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
  }
  const key = canonicalTileKey(url);
  try {
    const cached = await matchCachedTile(key);
    if (cached) return cached;
  } catch { /* önbellek okunamazsa ağdan devam */ }
  try {
    const response = await fetch(request);
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (response.ok && contentType.startsWith("image/")) {
      await storeAutoTile(key, response.clone());
    }
    return response;
  } catch {
    return offlinePlaceholder();
  }
}

function isCacheableAsset(url, request) {
  if (url.searchParams.has("_rsc")) return false;
  if (request.headers.get("rsc") === "1") return false;
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/brand/") ||
    url.pathname.startsWith("/nav-icons/") ||
    url.pathname.startsWith("/activity-figures/") ||
    url.pathname === "/sql-wasm.wasm" ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/favicon.svg" ||
    url.pathname === "/og.png"
  ) return true;
  return /\.(?:js|css|woff2?|wasm|png|jpe?g|webp|svg)$/i.test(url.pathname);
}

async function handleNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  const shellKey = `${self.location.origin}/`;
  try {
    const response = await fetch(request);
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (response.ok && contentType.includes("text/html")) {
      await cache.put(shellKey, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = await cache.match(shellKey).catch(() => undefined) || await cache.match(request, { ignoreSearch: true }).catch(() => undefined);
    if (cached) return cached;
    return new Response("ConnectTrail çevrimdışı · Uygulama önbelleği bulunamadı", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

async function handleAsset(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      await cache.put(request, response.clone()).catch(() => undefined);
      const keys = await cache.keys().catch(() => []);
      if (keys.length > SHELL_ASSET_LIMIT + 1) {
        // Keep the cached shell document ("/") and evict the oldest assets.
        const evict = keys.filter((entry) => entry.url !== `${self.location.origin}/`).slice(0, keys.length - SHELL_ASSET_LIMIT - 1);
        await Promise.all(evict.map((entry) => cache.delete(entry)));
      }
    }
    return response;
  } catch {
    const cached = await cache.match(request).catch(() => undefined);
    if (cached) return cached;
    return new Response("", { status: 504 });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === TILE_PATH) {
    event.respondWith(handleTileRequest(request, url));
    return;
  }
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (isCacheableAsset(url, request)) {
    event.respondWith(handleAsset(request));
  }
});
