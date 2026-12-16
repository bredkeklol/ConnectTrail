import { NextResponse } from "next/server";
import { enrichTerrainElevation } from "../../terrain-elevation";
import { getIdentity, identityFailure, IdentityError } from "../../server-identity";
import { allowRequest } from "../../rate-limit";

type RoutePoint = { lat: number; lon: number; ele?: number };

export async function POST(request: Request) {
  try {
    const identity = await getIdentity(request);
    if (!allowRequest(`walking-route:${identity.id}`, 120, 60_000)) {
      return NextResponse.json({ error: "Rota hesaplama istekleri çok sık. Lütfen kısa süre sonra yeniden deneyin" }, { status: 429, headers: { "cache-control": "no-store" } });
    }
    const body = await request.json() as { points?: RoutePoint[]; activity?: "walk" | "run" | "bike" };
    const points = Array.isArray(body.points) ? body.points.slice(0, 25) : [];
    if (points.length < 2 || points.some(point => !Number.isFinite(point.lat) || !Number.isFinite(point.lon) || Math.abs(point.lat) > 85 || Math.abs(point.lon) > 180)) {
      return NextResponse.json({ error: "En az iki geçerli rota noktası gerekli" }, { status: 400 });
    }
    const activity = body.activity === "bike" ? "bike" : body.activity === "run" ? "run" : "walk";
    const { env } = await import("cloudflare:workers");
    const accessToken = (env as unknown as { MAPBOX_ACCESS_TOKEN?: string }).MAPBOX_ACCESS_TOKEN?.trim() || process.env.MAPBOX_ACCESS_TOKEN?.trim();


    const profile = activity === "bike" ? "cycling" : "walking";
    const coordinates = points.map(point => `${point.lon},${point.lat}`).join(";");
    const url = new URL(accessToken ? `https://api.mapbox.com/directions/v5/mapbox/${profile}/${coordinates}` : `https://routing.openstreetmap.de/routed-${activity === "bike" ? "bike" : "foot"}/route/v1/${activity === "bike" ? "bike" : "foot"}/${coordinates}`);
    if (accessToken) url.searchParams.set("access_token", accessToken);
    url.searchParams.set("geometries", "geojson");
    url.searchParams.set("overview", "full");
    url.searchParams.set("steps", "false");
    const response = await fetch(url, { headers: { accept: "application/json", "User-Agent": "ConnectTrail/4.0 (+https://connecttrail-kayhan.kayhan-kopar-9928.chatgpt.site)" }, signal: AbortSignal.timeout(18000), cache: "no-store" });
    if (!response.ok) return NextResponse.json({ error: response.status === 429 ? "Rota servisi şu anda yoğun. Biraz sonra yeniden deneyin." : "Rota servisine şu anda ulaşılamıyor. Lütfen yeniden deneyin." }, { status: response.status === 429 ? 429 : 502 });
    const data = await response.json() as { code?: string; message?: string; routes?: Array<{ geometry?: { coordinates?: number[][] }; distance?: number; duration?: number }> };
    const selectedRoute = data.routes?.[0];
    const routed = (selectedRoute?.geometry?.coordinates || []).map(coordinate => ({ lat: Number(coordinate[1]), lon: Number(coordinate[0]) }));
    if (routed.length < 2) return NextResponse.json({ error: "Yürünebilir bağlantı bulunamadı" }, { status: 422 });
    const routedWithElevation = await enrichTerrainElevation(routed, accessToken);
    return NextResponse.json({ points: routedWithElevation, distanceKm: Number(((selectedRoute?.distance || 0) / 1000).toFixed(3)), durationSeconds: Number(selectedRoute?.duration || 0), profile, activity });
  } catch (error) {
    if (error instanceof IdentityError) return identityFailure(error);
    return NextResponse.json({ error: "Yürüyüş rotası servisine ulaşılamadı" }, { status: 502 });
  }
}
