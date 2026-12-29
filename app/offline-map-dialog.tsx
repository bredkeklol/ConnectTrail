"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RoutePoint } from "./route-types";
import {
  DEFAULT_ROUTE_BUFFER_METERS,
  MAX_OFFLINE_TILES,
  OFFLINE_AVERAGE_TILE_BYTES,
  clearOfflineMapCaches,
  downloadOfflineArea,
  estimateOfflineSelection,
  formatOfflineBytes,
  normalizeOfflineStyle,
  offlineStorageEstimate,
  offlineViewBounds,
  readOfflineAreas,
  removeOfflineArea,
  type OfflineDownloadProgress,
  type OfflineMapArea,
  type OfflineTileStyle,
} from "./offline-maps";
import {
  importOfflineMbTilesFile,
  offlineMbTilesTotalBytes,
  readOfflineMbTiles,
  removeOfflineMbTiles,
  type OfflineMbTilesMap,
} from "./offline-mbtiles";

type OfflineMapDialogProps = {
  open: boolean;
  onClose: () => void;
  language: "tr" | "en";
  layer: OfflineTileStyle;
  points?: RoutePoint[];
  viewCenter?: { lat: number; lon: number };
  viewZoom?: number;
  viewport?: { width: number; height: number };
  name?: string;
};

const LAYER_OPTIONS: OfflineTileStyle[] = ["map", "satellite", "terrain"];
const MAX_ZOOM_CHOICES = [13, 14, 15, 16, 17];

export function OfflineMapDialog({ open, onClose, language, layer, points, viewCenter, viewZoom, viewport, name }: OfflineMapDialogProps) {
  const tr = language !== "en";
  const styleLabel = (value: OfflineTileStyle) => value === "satellite" ? (tr ? "Uydu" : "Satellite") : value === "terrain" ? (tr ? "Arazi" : "Terrain") : (tr ? "Harita" : "Map");
  const routePoints = useMemo(() => (points || []).filter(point => point && Number.isFinite(point.lat) && Number.isFinite(point.lon)), [points]);
  const hasRoute = routePoints.length > 1;
  const viewportWidth = Number(viewport?.width) || 0;
  const viewportHeight = Number(viewport?.height) || 0;
  const hasView = Boolean(viewCenter && viewportWidth > 0 && viewportHeight > 0);
  const [style, setStyle] = useState<OfflineTileStyle>(normalizeOfflineStyle(layer));
  const [mode, setMode] = useState<"route" | "view">(hasRoute ? "route" : "view");
  const [maxZoom, setMaxZoom] = useState(16);
  const [areas, setAreas] = useState<OfflineMapArea[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [online, setOnline] = useState(true);
  const [storageEstimate, setStorageEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [deletingId, setDeletingId] = useState("");
  const [clearPending, setClearPending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [mbTilesMaps, setMbTilesMaps] = useState<OfflineMbTilesMap[]>([]);
  const [mbTilesImporting, setMbTilesImporting] = useState(false);
  const [mbTilesDeletingId, setMbTilesDeletingId] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const mbTilesInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const updateOnline = () => setOnline(typeof navigator === "undefined" ? true : navigator.onLine);
    updateOnline();
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setStyle(normalizeOfflineStyle(layer));
    setMode(hasRoute ? "route" : "view");
    setMaxZoom(16);
    setError("");
    setSuccess("");
    setProgress(null);
    setAreas(readOfflineAreas());
    setMbTilesMaps(readOfflineMbTiles());
    setClearPending(false);
    let active = true;
    void offlineStorageEstimate().then(estimate => { if (active) setStorageEstimate(estimate); });
    return () => { active = false; };
  }, [open, layer, hasRoute]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        abortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const minZoom = useMemo(() => {
    if (mode === "route") return Math.min(10, maxZoom);
    const current = Number.isFinite(viewZoom) ? Math.floor(Number(viewZoom)) : 10;
    return Math.max(3, Math.min(maxZoom, current - 1));
  }, [mode, maxZoom, viewZoom]);

  const selection = useMemo(() => {
    if (!open) return { count: 0, bytes: 0 };
    if (mode === "route" && hasRoute) {
      const estimate = estimateOfflineSelection({ style, minZoom, maxZoom, points: routePoints, bufferMeters: DEFAULT_ROUTE_BUFFER_METERS });
      return { count: estimate.count, bytes: estimate.bytes };
    }
    if (viewCenter && viewportWidth > 0 && viewportHeight > 0) {
      const bounds = offlineViewBounds(viewCenter, viewZoom ?? 12, viewportWidth, viewportHeight);
      const estimate = estimateOfflineSelection({ style, minZoom, maxZoom, bounds });
      return { count: estimate.count, bytes: estimate.bytes };
    }
    return { count: 0, bytes: 0 };
  }, [open, mode, hasRoute, style, minZoom, maxZoom, routePoints, viewCenter, viewZoom, viewportWidth, viewportHeight]);

  const tooLarge = selection.count > MAX_OFFLINE_TILES;
  const percent = progress ? Math.min(100, Math.round(progress.completed / Math.max(1, progress.total) * 100)) : 0;
  const totalBytes = areas.reduce((sum, area) => sum + area.bytes, 0);

  const closeDialog = () => {
    abortRef.current?.abort();
    onClose();
  };

  const startDownload = async () => {
    if (busy || !online || selection.count === 0 || tooLarge) return;
    const chosenStyle = normalizeOfflineStyle(style);
    const label = styleLabel(chosenStyle);
    const areaName = mode === "route" && name?.trim()
      ? `${name.trim()} · ${label}`
      : `${mode === "route" ? (tr ? "Rota çevresi" : "Route area") : (tr ? "Mevcut görünüm" : "Current view")} · ${label} · ${new Date().toLocaleDateString(tr ? "tr-TR" : "en-US")}`;
    const options = mode === "route" && hasRoute
      ? { style: chosenStyle, minZoom, maxZoom, points: routePoints, bufferMeters: DEFAULT_ROUTE_BUFFER_METERS, name: areaName }
      : viewCenter && viewportWidth > 0 && viewportHeight > 0
        ? { style: chosenStyle, minZoom, maxZoom, bounds: offlineViewBounds(viewCenter, viewZoom ?? 12, viewportWidth, viewportHeight), name: areaName }
        : null;
    if (!options) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError("");
    setSuccess("");
    setProgress({ completed: 0, total: selection.count, bytes: 0, failed: 0 });
    try {
      const area = await downloadOfflineArea(options, setProgress, controller.signal);
      setAreas(readOfflineAreas());
      void offlineStorageEstimate().then(setStorageEstimate);
      setSuccess(tr
        ? `“${area.name}” çevrimdışı kullanıma hazır · ${area.tileCount} döşeme · ${formatOfflineBytes(area.bytes)}`
        : `“${area.name}” is ready offline · ${area.tileCount} tiles · ${formatOfflineBytes(area.bytes)}`);
      setProgress(null);
    } catch (caught) {
      if (controller.signal.aborted) setError(tr ? "İndirme iptal edildi" : "Download cancelled");
      else setError(caught instanceof Error ? caught.message : (tr ? "İndirme başarısız oldu" : "Download failed"));
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  const removeArea = async (id: string) => {
    if (busy || deletingId) return;
    setDeletingId(id);
    setError("");
    try {
      await removeOfflineArea(id);
      setAreas(readOfflineAreas());
      void offlineStorageEstimate().then(setStorageEstimate);
    } finally {
      setDeletingId("");
    }
  };

  const importMbTiles = async (file: File | undefined) => {
    if (!file || mbTilesImporting) return;
    setMbTilesImporting(true);
    setError("");
    setSuccess("");
    try {
      const added = await importOfflineMbTilesFile(file, normalizeOfflineStyle(style));
      setMbTilesMaps(readOfflineMbTiles());
      void offlineStorageEstimate().then(setStorageEstimate);
      setSuccess(tr
        ? `“${added.name}” MBTiles haritası eklendi · ${added.tileCount.toLocaleString("tr-TR")} döşeme · ${formatOfflineBytes(added.sizeBytes)}`
        : `“${added.name}” MBTiles map added · ${added.tileCount.toLocaleString("en-US")} tiles · ${formatOfflineBytes(added.sizeBytes)}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : (tr ? "MBTiles dosyası eklenemedi" : "Could not add MBTiles file"));
    } finally {
      setMbTilesImporting(false);
      if (mbTilesInputRef.current) mbTilesInputRef.current.value = "";
    }
  };

  const deleteMbTilesMap = async (id: string) => {
    if (busy || mbTilesDeletingId) return;
    setMbTilesDeletingId(id);
    setError("");
    try {
      await removeOfflineMbTiles(id);
      setMbTilesMaps(readOfflineMbTiles());
      void offlineStorageEstimate().then(setStorageEstimate);
    } finally {
      setMbTilesDeletingId("");
    }
  };

  const clearAll = async () => {
    if (busy || clearing) return;
    if (!clearPending) {
      setClearPending(true);
      return;
    }
    setClearPending(false);
    setClearing(true);
    setError("");
    setSuccess("");
    try {
      await clearOfflineMapCaches();
      setAreas([]);
      void offlineStorageEstimate().then(setStorageEstimate);
    } finally {
      setClearing(false);
    }
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="modal-back offline-map-back" role="presentation" onPointerDown={event => event.stopPropagation()} onMouseDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) closeDialog(); }} onClick={event => event.stopPropagation()}>
      <section className="modal offline-map-modal" role="dialog" aria-modal="true" aria-labelledby="offline-map-title">
        <header className="offline-map-head">
          <div>
            <p className="eyebrow">{tr ? "ÇEVRİMDIŞI HARİTA" : "OFFLINE MAP"}</p>
            <h2 id="offline-map-title">{tr ? "Harita alanı indir" : "Download map area"}</h2>
            <small>{tr ? "İnternet olmadan kullanmak için bölgeyi cihaza kaydedin." : "Save an area on this device for use without internet."}</small>
          </div>
          <button type="button" className="offline-map-close" onClick={closeDialog} aria-label={tr ? "Kapat" : "Close"}>×</button>
        </header>

        {!online && <p className="offline-map-warning" role="status">{tr ? "Şu anda çevrimdışısınız. Yeni indirme için bağlantı gerekir; kayıtlı alanlar haritada kullanılmaya devam eder." : "You are offline. New downloads need a connection; saved areas remain available on the map."}</p>}

        <div className="offline-map-field">
          <span>{tr ? "Alan" : "Area"}</span>
          <div className="offline-map-segment" role="group" aria-label={tr ? "İndirilecek alan" : "Area to download"}>
            {hasRoute && <button type="button" className={mode === "route" ? "active" : ""} aria-pressed={mode === "route"} disabled={busy} onClick={() => setMode("route")}>{tr ? "Rota çevresi" : "Route corridor"}</button>}
            {hasView && <button type="button" className={mode === "view" ? "active" : ""} aria-pressed={mode === "view"} disabled={busy} onClick={() => setMode("view")}>{tr ? "Mevcut görünüm" : "Current view"}</button>}
            {!hasRoute && !hasView && <small>{tr ? "İndirilecek alan bulunamadı." : "No area available to download."}</small>}
          </div>
        </div>

        <div className="offline-map-field">
          <span>{tr ? "Katman" : "Layer"}</span>
          <div className="offline-map-segment" role="group" aria-label={tr ? "Harita katmanı" : "Map layer"}>
            {LAYER_OPTIONS.map(option => (
              <button key={option} type="button" className={style === option ? "active" : ""} aria-pressed={style === option} disabled={busy} onClick={() => setStyle(option)}>{styleLabel(option)}</button>
            ))}
          </div>
        </div>

        <div className="offline-map-field">
          <span>{tr ? "En yüksek yakınlaştırma" : "Maximum zoom"}</span>
          <select value={maxZoom} disabled={busy} onChange={event => setMaxZoom(Number(event.target.value))} aria-label={tr ? "En yüksek yakınlaştırma" : "Maximum zoom"}>
            {MAX_ZOOM_CHOICES.map(value => <option key={value} value={value}>{`z${value}`}</option>)}
          </select>
        </div>

        <div className="offline-map-estimate" role="status">
          <span>{tr ? "Döşeme" : "Tiles"}: {selection.count.toLocaleString(tr ? "tr-TR" : "en-US")}</span>
          <span>{tr ? "Yaklaşık boyut" : "Approx. size"}: {formatOfflineBytes(selection.bytes)}</span>
          <span>{`z${minZoom}–z${maxZoom}`}</span>
          <span>{styleLabel(style)}</span>
        </div>
        {tooLarge && <p className="offline-map-error">{tr ? `Bu seçim ${selection.count.toLocaleString("tr-TR")} döşeme içeriyor · En fazla ${MAX_OFFLINE_TILES.toLocaleString("tr-TR")} döşeme indirilebilir. En yüksek yakınlaştırmayı düşürün.` : `This selection has ${selection.count.toLocaleString("en-US")} tiles · Maximum ${MAX_OFFLINE_TILES.toLocaleString("en-US")} tiles can be downloaded. Lower the maximum zoom.`}</p>}
        {mode === "route" && hasRoute && <p className="offline-map-note">{tr ? "Rota çizgisinin çevresindeki 2 km'lik şerit indirilir." : "A 2 km corridor around the route line is downloaded."}</p>}

        {progress && (
          <div className="offline-map-progress-wrap">
            <div className="offline-map-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.completed}>
              <i style={{ width: `${percent}%` }} />
            </div>
            <small>{`${progress.completed.toLocaleString(tr ? "tr-TR" : "en-US")} / ${progress.total.toLocaleString(tr ? "tr-TR" : "en-US")} · ${formatOfflineBytes(progress.bytes)}`}</small>
          </div>
        )}
        {error && <p className="offline-map-error" role="alert">{error}</p>}
        {success && <p className="offline-map-success" role="status">{success}</p>}

        <div className="offline-map-actions">
          {!busy
            ? <button type="button" className="offline-map-primary" disabled={!online || selection.count === 0 || tooLarge} onClick={() => void startDownload()}>{tr ? "İndir" : "Download"}</button>
            : <button type="button" className="offline-map-secondary" onClick={() => abortRef.current?.abort()}>{tr ? "İndirmeyi iptal et" : "Cancel download"}</button>}
          <button type="button" className="offline-map-secondary" disabled={busy} onClick={closeDialog}>{tr ? "Kapat" : "Close"}</button>
        </div>

        <section className="offline-map-saved" aria-label={tr ? "Kayıtlı çevrimdışı alanlar" : "Saved offline areas"}>
          <div className="offline-map-saved-head">
            <div>
              <strong>{tr ? "Kayıtlı alanlar" : "Saved areas"}</strong>
              <small>{areas.length} {tr ? "alan" : "areas"} · {formatOfflineBytes(totalBytes)}</small>
            </div>
            {areas.length > 0 && (
              <button type="button" className={clearPending ? "offline-map-delete danger" : "offline-map-delete"} disabled={busy || clearing} onClick={() => void clearAll()}>
                {clearPending ? (tr ? "Emin misiniz? Evet, temizle" : "Sure? Yes, clear") : (tr ? "Alanları temizle" : "Clear areas")}
              </button>
            )}
          </div>
          {clearPending && <button type="button" className="offline-map-secondary" onClick={() => setClearPending(false)}>{tr ? "Vazgeç" : "Cancel"}</button>}
          {areas.length === 0
            ? <p className="offline-map-note">{tr ? "Henüz indirilmiş alan yok. Bir alan indirdiğinizde harita çevrimdışıyken buradan yüklenir." : "No downloaded areas yet. After downloading, maps load from here while offline."}</p>
            : (
              <ul className="offline-map-list">
                {areas.map(area => (
                  <li key={area.id}>
                    <div>
                      <strong>{area.name}</strong>
                      <small>{styleLabel(area.style)} · {`z${area.minZoom}–z${area.maxZoom}`} · {area.tileCount.toLocaleString(tr ? "tr-TR" : "en-US")} {tr ? "döşeme" : "tiles"} · {formatOfflineBytes(area.bytes)}</small>
                      <small>{area.createdAt ? new Intl.DateTimeFormat(tr ? "tr-TR" : "en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(area.createdAt)) : ""}</small>
                    </div>
                    <button type="button" className="offline-map-delete" disabled={busy || deletingId === area.id || clearing} onClick={() => void removeArea(area.id)} aria-label={tr ? `${area.name} alanını sil` : `Delete ${area.name}`}>{deletingId === area.id ? "…" : (tr ? "Sil" : "Delete")}</button>
                  </li>
                ))}
              </ul>
            )}
          {storageEstimate && storageEstimate.quota > 0 && <p className="offline-map-note">{tr ? "Cihaz deposu" : "Device storage"}: {formatOfflineBytes(storageEstimate.usage)} / {formatOfflineBytes(storageEstimate.quota)}</p>}
          <p className="offline-map-note">{tr ? "İndirilen haritalar bu cihazda saklanır. Daha önce açtığınız harita döşemeleri de çevrimdışıyken kullanılabilir." : "Downloaded maps are stored on this device. Map tiles you viewed earlier are also available offline."}</p>
        </section>

        <section className="offline-map-saved" aria-label={tr ? "MBTiles haritaları" : "MBTiles maps"}>
          <div className="offline-map-saved-head">
            <div>
              <strong>{tr ? "MBTiles haritaları" : "MBTiles maps"}</strong>
              <small>{mbTilesMaps.length} {tr ? "dosya" : "files"} · {formatOfflineBytes(offlineMbTilesTotalBytes())}</small>
            </div>
            <button type="button" className="offline-map-delete" disabled={busy || mbTilesImporting} onClick={() => mbTilesInputRef.current?.click()}>
              {mbTilesImporting ? (tr ? "Ekleniyor…" : "Adding…") : (tr ? "MBTiles ekle" : "Add MBTiles")}
            </button>
            <input ref={mbTilesInputRef} type="file" accept=".mbtiles,application/x-sqlite3" hidden onChange={event => { void importMbTiles(event.currentTarget.files?.[0]); }} />
          </div>
          <p className="offline-map-note">{tr ? "Cihazdaki raster (.mbtiles) dosyasını seçili katmana ekleyin. Dosya cihazda saklanır; internet gerekmez." : "Add a raster (.mbtiles) file from this device to the selected layer. The file is stored on the device; no internet is needed."}</p>
          {mbTilesMaps.length > 0 && (
            <ul className="offline-map-list">
              {mbTilesMaps.map(map => (
                <li key={map.id}>
                  <div>
                    <strong>{map.name}</strong>
                    <small>{styleLabel(map.style)} · {`z${map.minZoom}–z${map.maxZoom}`} · {map.tileCount.toLocaleString(tr ? "tr-TR" : "en-US")} {tr ? "döşeme" : "tiles"} · {formatOfflineBytes(map.sizeBytes)}</small>
                    <small>{map.storage === "native" ? (tr ? "Yerel uygulama deposu" : "Native app storage") : (tr ? "Tarayıcı deposu" : "Browser storage")}</small>
                  </div>
                  <button type="button" className="offline-map-delete" disabled={busy || mbTilesDeletingId === map.id} onClick={() => void deleteMbTilesMap(map.id)} aria-label={tr ? `${map.name} MBTiles haritasını sil` : `Delete ${map.name} MBTiles map`}>{mbTilesDeletingId === map.id ? "…" : (tr ? "Sil" : "Delete")}</button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="offline-map-credit">{tr ? `Tahmini boyut ortalama ${formatOfflineBytes(OFFLINE_AVERAGE_TILE_BYTES[style])}/döşeme üzerinden hesaplanır.` : `Estimated size uses an average of ${formatOfflineBytes(OFFLINE_AVERAGE_TILE_BYTES[style])} per tile.`}</p>
      </section>
    </div>,
    document.body,
  );
}
