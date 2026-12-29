import { WebPlugin } from "@capacitor/core";

export type OfflineTileStyle = "map" | "satellite" | "terrain";

export interface OfflineTileMapEntry {
  id: string;
  path: string;
  style: OfflineTileStyle;
  minZoom?: number;
  maxZoom?: number;
}

export interface StartOptions {
  port?: number;
  maps: OfflineTileMapEntry[];
}

export interface StartResult {
  baseUrl: string;
  port: number;
  maps: number;
}

export interface ServerStatus {
  running: boolean;
  baseUrl: string | null;
  port: number;
  maps: number;
}

export interface ConnectTrailOfflineServerPlugin {
  start(options: StartOptions): Promise<StartResult>;
  stop(): Promise<void>;
  getStatus(): Promise<ServerStatus>;
}

export declare class ConnectTrailOfflineServerWeb extends WebPlugin implements ConnectTrailOfflineServerPlugin {
  start(options: StartOptions): Promise<StartResult>;
  stop(): Promise<void>;
  getStatus(): Promise<ServerStatus>;
}

export declare const ConnectTrailOfflineServer: ConnectTrailOfflineServerPlugin;
