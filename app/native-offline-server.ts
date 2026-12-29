import { Capacitor } from "@capacitor/core";
import { ConnectTrailOfflineServer } from "@connecttrail/offline-server";

export type NativeOfflineTileMap = {
  id: string;
  path: string;
  style: "map" | "satellite" | "terrain";
  minZoom: number;
  maxZoom: number;
};

export type NativeOfflineServerState = {
  running: boolean;
  baseUrl: string | null;
  port: number;
  maps: number;
  lastError: string;
};

type NativeOfflineServerBridge = {
  start: (options: { port: number; maps: NativeOfflineTileMap[]; token: string }) => Promise<{ baseUrl?: string | null; port?: number; maps?: number }>;
  stop: () => Promise<void>;
};

let offlineServerToken = "";

function generateOfflineServerToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Per-server secret that the native loopback HTTP server requires on every request. */
export function currentNativeOfflineServerToken() {
  return offlineServerToken;
}

const stoppedState = (lastError = ""): NativeOfflineServerState => ({
  running: false,
  baseUrl: null,
  port: 0,
  maps: 0,
  lastError,
});

let state: NativeOfflineServerState = stoppedState();
let bridgeOverride: NativeOfflineServerBridge | null = null;

/** Yerel HTTP sunucusu köprüsünü testlerde değiştirmek için DI noktası. */
export function setNativeOfflineServerBridgeForTests(bridge: NativeOfflineServerBridge | null) {
  bridgeOverride = bridge;
  offlineServerToken = "";
  state = stoppedState();
}

export function isNativeOfflineServerSupported() {
  if (bridgeOverride) return true;
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("ConnectTrailOfflineServer");
}

export function getNativeOfflineServerState() {
  return state;
}

export async function syncNativeOfflineMapServer(maps: NativeOfflineTileMap[]) {
  if (!isNativeOfflineServerSupported()) {
    state = stoppedState();
    return state;
  }
  const bridge = bridgeOverride ?? ConnectTrailOfflineServer;
  try {
    if (!maps.length) {
      if (state.running) await bridge.stop().catch(() => undefined);
      offlineServerToken = "";
      state = stoppedState();
      return state;
    }
    if (!offlineServerToken) offlineServerToken = generateOfflineServerToken();
    const result = await bridge.start({ port: 0, maps, token: offlineServerToken });
    const baseUrl = typeof result?.baseUrl === "string" && result.baseUrl.trim()
      ? result.baseUrl.trim().replace(/\/+$/, "")
      : null;
    state = {
      running: Boolean(baseUrl),
      baseUrl,
      port: Number(result?.port) || 0,
      maps: Number(result?.maps) || maps.length,
      lastError: baseUrl ? "" : "Yerel harita sunucusu adres döndürmedi",
    };
  } catch (error) {
    offlineServerToken = "";
    state = stoppedState(error instanceof Error ? error.message : "Yerel harita sunucusu başlatılamadı");
  }
  return state;
}

export async function stopNativeOfflineMapServer() {
  const bridge = bridgeOverride ?? ConnectTrailOfflineServer;
  if (isNativeOfflineServerSupported()) {
    try {
      await bridge.stop();
    } catch { /* zaten kapalı olabilir */ }
  }
  offlineServerToken = "";
  state = stoppedState();
}
