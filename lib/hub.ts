import type { WebSocket } from "ws";

export interface SignalItem {
  id: number;
  deviceId: string;
  target: "camera" | "viewer";
  payload: unknown;
  ts: number;
}

export interface RcHub {
  espControlSockets: Map<string, Set<WebSocket>>;
  espLastSeenMs: Map<string, number>;
  webControlSockets: Map<string, Set<WebSocket>>;
  latestTelemetry: Map<string, Record<string, unknown>>;
  webrtcPeers: Map<string, { camera: Set<WebSocket>; viewers: Set<WebSocket> }>;
  signalQueue: SignalItem[];
  nextSignalId: number;
  tablesReady: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __rcHub: RcHub | undefined;
}

export function getHub(): RcHub {
  if (!globalThis.__rcHub) {
    globalThis.__rcHub = {
      espControlSockets: new Map(),
      espLastSeenMs: new Map(),
      webControlSockets: new Map(),
      latestTelemetry: new Map(),
      webrtcPeers: new Map(),
      signalQueue: [],
      nextSignalId: 1,
      tablesReady: false,
    };
  }
  return globalThis.__rcHub;
}

const NEON_SQL_URL = "https://ep-plain-credit-bezwojb2-pooler.c-9.us-east-2.aws.neon.tech/sql";
const NEON_CONN =
  process.env.NEON_DATABASE_URL ||
  "postgresql://neondb_owner:npg_AJlyfqDG4p9u@ep-plain-credit-bezwojb2-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

export async function neonQuery<T = Record<string, unknown>>(
  query: string,
  params: unknown[] = []
): Promise<{ rows: T[] }> {
  const res = await fetch(NEON_SQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": NEON_CONN,
    },
    body: JSON.stringify({ query, params }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Neon SQL ${res.status}`);
  }
  return (await res.json()) as { rows: T[] };
}

export async function ensureTables(): Promise<void> {
  const hub = getHub();
  if (hub.tablesReady) return;
  await neonQuery(`
    CREATE TABLE IF NOT EXISTS rc_webrtc_signals (
      id BIGSERIAL PRIMARY KEY,
      device_id TEXT NOT NULL,
      target TEXT NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await neonQuery(`
    CREATE TABLE IF NOT EXISTS rc_live_bus (
      device_id TEXT PRIMARY KEY,
      latest_cmd JSONB,
      cmd_updated_at TIMESTAMPTZ,
      latest_telemetry JSONB,
      tel_updated_at TIMESTAMPTZ
    );
  `);
  hub.tablesReady = true;
}

export function getIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" },
  ];
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME || undefined,
      credential: process.env.TURN_CREDENTIAL || undefined,
    });
  }
  return servers;
}
