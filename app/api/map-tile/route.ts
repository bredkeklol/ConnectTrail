import { NextRequest, NextResponse } from "next/server";
import { getIdentity, identityFailure } from "../../server-identity";
import { allowRequest } from "../../rate-limit";

const styles = {
  standard: "streets-v12",
  satellite: "satellite-streets-v12",
  terrain: "outdoors-v12",
} as const;

type CachedIdentity = { id: string; expiresAt: number };
const identityCache = new Map<string, CachedIdentity>();
const IDENTITY_CACHE_TTL_MS = 30_000;

function requestToken(request: NextRequest) {
  const authorization = request.headers.get("authorization") || "";
  if (authorization.startsWith("Bearer ")) return authorization.slice(7);
  const match = (request.headers.get("cookie") || "").match(/(?:^|;\s*)ct_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function authenticate(request: NextRequest) {
  const token = requestToken(request);
  if (token) {
    const cached = identityCache.get(token);
    if (cached && cached.expiresAt > Date.now()) return cached.id;
  }
  const identity = await getIdentity(request);
  if (token) {
    if (identityCache.size >= 500) {
      for (const [key, value] of identityCache) {
        if (value.expiresAt <= Date.now()) identityCache.delete(key);
      }
      if (identityCache.size >= 500) identityCache.clear();
    }
    identityCache.set(token, { id: identity.id, expiresAt: Date.now() + IDENTITY_CACHE_TTL_MS });
  }
  return identity.id;
}

export async function GET(request: NextRequest) {
  let userId = "";
  try {
    userId = await authenticate(request);
  } catch (error) {
    return identityFailure(error);
  }
  if (!allowRequest(`map-tile:${userId}`, 600, 60_000)) {
    return NextResponse.json(
      { error: "Harita istekleri çok sık. Lütfen kısa süre sonra yeniden deneyin" },
      { status: 429, headers: { "cache-control": "no-store" } },
    );
  }

  const { env } = await import("cloudflare:workers");
  const token = (env as unknown as { MAPBOX_ACCESS_TOKEN?: string }).MAPBOX_ACCESS_TOKEN?.trim() || process.env.MAPBOX_ACCESS_TOKEN?.trim();


  const z = Number(request.nextUrl.searchParams.get("z"));
  const x = Number(request.nextUrl.searchParams.get("x"));
  const y = Number(request.nextUrl.searchParams.get("y"));
  const requestedStyle = request.nextUrl.searchParams.get("style") || "standard";
  const style = styles[requestedStyle as keyof typeof styles] || styles.standard;
  const highDensity = request.nextUrl.searchParams.get("scale") === "2";
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 20 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    return NextResponse.json({ error: "Geçersiz harita kutucuğu" }, { status: 400 });
  }

  const url = token
    ? new URL(`https://api.mapbox.com/styles/v1/mapbox/${style}/tiles/256/${z}/${x}/${y}${highDensity ? "@2x" : ""}`)
    : new URL(requestedStyle === "satellite"
      ? `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`
      : requestedStyle === "terrain"
        ? `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`
        : `https://tile.openstreetmap.org/${z}/${x}/${y}.png`);
  if (token) url.searchParams.set("access_token", token);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), headers: {
      "User-Agent": "ConnectTrail/4.0 (+https://connecttrail-kayhan.kayhan-kopar-9928.chatgpt.site)",
      "Referer": request.headers.get("referer") || request.nextUrl.origin,
    } });
    if (!response.ok) return NextResponse.json({ error: "Harita servisine şu anda ulaşılamıyor" }, { status: 502 });
    return new NextResponse(response.body, { headers: {
      "content-type": response.headers.get("content-type") || "image/png",
      "cache-control": "public, max-age=604800, s-maxage=604800",
    } });
  } catch {
    return NextResponse.json({ error: "Harita bağlantısı zaman aşımına uğradı" }, { status: 504 });
  }
}
