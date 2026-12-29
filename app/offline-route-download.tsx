"use client";
import { useCallback, useRef, useState } from "react";
import type { RoutePoint } from "./route-types";
import {
  DEFAULT_ROUTE_BUFFER_METERS,
  downloadOfflineArea,
  planOfflineRouteSatelliteDownload,
  readOfflineAreas,
} from "./offline-maps";

export type OfflineRouteDownloadProgress = { completed: number; total: number };

export function hasOfflineSatelliteMap() {
  return readOfflineAreas().some(area => area.style === "satellite" && area.tileCount > 0);
}

export function useOfflineRouteSatelliteDownload({ notify, language, name, onStart }: {
  notify: (message: string) => void;
  language: "tr" | "en";
  name?: string;
  onStart?: () => void;
}) {
  const tr = language !== "en";
  const [progress, setProgress] = useState<OfflineRouteDownloadProgress | null>(null);
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const start = useCallback(async (rawPoints: RoutePoint[]) => {
    if (busyRef.current) return false;
    const points = (rawPoints || []).filter(point => point && Number.isFinite(point.lat) && Number.isFinite(point.lon));
    if (points.length <= 1) {
      notify(tr ? "Çevrimdışı indirme için önce bir rota seçin" : "Select a route before downloading offline");
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      notify(tr ? "İnternet bağlantısı yok · Çevrimdışı uydu indirmesi için bağlanın" : "No internet connection · Go online to download satellite tiles");
      return false;
    }
    const plan = planOfflineRouteSatelliteDownload(points);
    if (!plan) {
      notify(tr ? "Bu rota 12.000 döşeme sınırını aşıyor · Daha kısa bir rota seçin" : "This route exceeds the 12,000 tile limit · Choose a shorter route");
      return false;
    }
    busyRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ completed: 0, total: plan.tileCount });
    notify(tr
      ? `Çevrimdışı uydu indiriliyor · z${plan.minZoom}–z${plan.maxZoom} · ${plan.tileCount.toLocaleString("tr-TR")} döşeme`
      : `Downloading offline satellite · z${plan.minZoom}–z${plan.maxZoom} · ${plan.tileCount.toLocaleString("en-US")} tiles`);
    onStart?.();
    try {
      const area = await downloadOfflineArea({
        style: "satellite",
        minZoom: plan.minZoom,
        maxZoom: plan.maxZoom,
        points,
        bufferMeters: DEFAULT_ROUTE_BUFFER_METERS,
        name: name?.trim() || (tr ? "Çevrimdışı uydu rotası" : "Offline satellite route"),
      }, next => setProgress({ completed: next.completed, total: next.total }), controller.signal);
      notify(tr
        ? `Çevrimdışı uydu hazır · ${area.tileCount.toLocaleString("tr-TR")} döşeme · z${plan.minZoom}–z${plan.maxZoom}`
        : `Offline satellite ready · ${area.tileCount.toLocaleString("en-US")} tiles · z${plan.minZoom}–z${plan.maxZoom}`);
      return true;
    } catch (error) {
      if (controller.signal.aborted) notify(tr ? "Çevrimdışı indirme iptal edildi" : "Offline download cancelled");
      else notify(error instanceof Error ? error.message : (tr ? "Çevrimdışı indirme başarısız oldu" : "Offline download failed"));
      return false;
    } finally {
      busyRef.current = false;
      abortRef.current = null;
      setProgress(null);
    }
  }, [notify, tr, name, onStart]);

  return { progress, start, cancel };
}

export function OfflineRouteProgressBadge({ progress, language, onCancel }: {
  progress: OfflineRouteDownloadProgress | null;
  language: "tr" | "en";
  onCancel: () => void;
}) {
  if (!progress) return null;
  const tr = language !== "en";
  const total = Math.max(1, progress.total);
  const percent = Math.max(0, Math.min(100, Math.round(progress.completed / total * 100)));
  return <div className="map-offline-progress" role="status" aria-live="polite" aria-label={tr ? "Çevrimdışı uydu indiriliyor" : "Downloading offline satellite"}>
    <span>{tr ? "Çevrimdışı uydu" : "Offline satellite"}</span>
    <b>{progress.completed.toLocaleString(tr ? "tr-TR" : "en-US")} / {progress.total.toLocaleString(tr ? "tr-TR" : "en-US")} · %{percent}</b>
    <button type="button" onClick={onCancel} aria-label={tr ? "İndirmeyi iptal et" : "Cancel download"}>×</button>
  </div>;
}
