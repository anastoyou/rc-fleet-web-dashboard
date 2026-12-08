import { connection } from "next/server";
import { upgradeWebSocket, type WebSocketData } from "@vercel/functions";
import type { WebSocket } from "ws";
import { ensureTables, getHub, neonQuery } from "@/lib/hub";

function getSocketSet(map: Map<string, Set<WebSocket>>, key: string): Set<WebSocket> {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  return set;
}

function safeSend(ws: WebSocket, data: string) {
  if (ws.readyState === 1) {
    ws.send(data);
  }
}

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  const role = url.searchParams.get("role") === "esp32" ? "esp32" : "controller";
  const deviceId = url.searchParams.get("deviceId") || "CAR_001";

  return upgradeWebSocket((ws) => {
    const hub = getHub();
    const targetSet = getSocketSet(
      role === "esp32" ? hub.espControlSockets : hub.webControlSockets,
      deviceId
    );
    targetSet.add(ws);

    let lastDbWriteCmdMs = 0;
    let lastDbWriteTelMs = 0;
    let lastSeenDbCmdTs = "";
    let lastSeenDbTelTs = "";

    if (role === "esp32") {
      const onlineMsg = JSON.stringify({ type: "esp_status", deviceId, online: true });
      hub.webControlSockets.get(deviceId)?.forEach((c) => safeSend(c, onlineMsg));
    } else {
      const espCount = hub.espControlSockets.get(deviceId)?.size ?? 0;
      safeSend(ws, JSON.stringify({ type: "esp_status", deviceId, online: espCount > 0 }));
      const cached = hub.latestTelemetry.get(deviceId);
      if (cached) {
        safeSend(ws, JSON.stringify(cached));
      }
    }

    // Cross-instance Neon bus sync only when the peer is not on this Fluid Compute instance
    const syncTimer = setInterval(async () => {
      try {
        if (role === "esp32" && (hub.webControlSockets.get(deviceId)?.size ?? 0) === 0) {
          await ensureTables();
          const res = await neonQuery<{ latest_cmd: unknown; cmd_updated_at: string }>(
            `SELECT latest_cmd, cmd_updated_at::text FROM rc_live_bus WHERE device_id = $1 AND cmd_updated_at > NOW() - INTERVAL '3 seconds'`,
            [deviceId]
          );
          const row = res.rows[0];
          if (row && row.cmd_updated_at && row.cmd_updated_at !== lastSeenDbCmdTs && row.latest_cmd) {
            lastSeenDbCmdTs = row.cmd_updated_at;
            safeSend(ws, typeof row.latest_cmd === "string" ? row.latest_cmd : JSON.stringify(row.latest_cmd));
          }
        } else if (role === "controller" && (hub.espControlSockets.get(deviceId)?.size ?? 0) === 0) {
          await ensureTables();
          const res = await neonQuery<{ latest_telemetry: unknown; tel_updated_at: string }>(
            `SELECT latest_telemetry, tel_updated_at::text FROM rc_live_bus WHERE device_id = $1 AND tel_updated_at > NOW() - INTERVAL '6 seconds'`,
            [deviceId]
          );
          const row = res.rows[0];
          if (row && row.tel_updated_at && row.tel_updated_at !== lastSeenDbTelTs && row.latest_telemetry) {
            lastSeenDbTelTs = row.tel_updated_at;
            safeSend(ws, typeof row.latest_telemetry === "string" ? row.latest_telemetry : JSON.stringify(row.latest_telemetry));
          }
        }
      } catch {
        // Ignore transient DB polling errors
      }
    }, 250);

    ws.on("message", async (raw: WebSocketData) => {
      const text = typeof raw === "string" ? raw : raw.toString();
      if (!text || text === "ping") {
        if (text === "ping") safeSend(ws, "pong");
        return;
      }

      if (role === "controller") {
        const espPeers = hub.espControlSockets.get(deviceId);
        if (espPeers && espPeers.size > 0) {
          espPeers.forEach((espWs) => safeSend(espWs, text));
        } else {
          const now = Date.now();
          const isEstop = text.includes('"estop"') || text.includes('"eStop":true');
          if (isEstop || now - lastDbWriteCmdMs >= 150) {
            lastDbWriteCmdMs = now;
            ensureTables()
              .then(() =>
                neonQuery(
                  `INSERT INTO rc_live_bus (device_id, latest_cmd, cmd_updated_at)
                   VALUES ($1, $2::jsonb, NOW())
                   ON CONFLICT (device_id) DO UPDATE SET latest_cmd = $2::jsonb, cmd_updated_at = NOW()`,
                  [deviceId, text]
                )
              )
              .catch(() => {});
          }
        }
      } else {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          hub.latestTelemetry.set(deviceId, parsed);
        } catch {
          // Forward raw even if non-JSON
        }
        const webPeers = hub.webControlSockets.get(deviceId);
        if (webPeers && webPeers.size > 0) {
          webPeers.forEach((webWs) => safeSend(webWs, text));
        } else {
          const now = Date.now();
          if (now - lastDbWriteTelMs >= 1000) {
            lastDbWriteTelMs = now;
            ensureTables()
              .then(() =>
                neonQuery(
                  `INSERT INTO rc_live_bus (device_id, latest_telemetry, tel_updated_at)
                   VALUES ($1, $2::jsonb, NOW())
                   ON CONFLICT (device_id) DO UPDATE SET latest_telemetry = $2::jsonb, tel_updated_at = NOW()`,
                  [deviceId, text]
                )
              )
              .catch(() => {});
          }
        }
      }
    });

    const cleanup = () => {
      clearInterval(syncTimer);
      targetSet.delete(ws);
      if (role === "esp32" && targetSet.size === 0) {
        const offlineMsg = JSON.stringify({ type: "esp_status", deviceId, online: false });
        hub.webControlSockets.get(deviceId)?.forEach((c) => safeSend(c, offlineMsg));
      }
    };

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });
}
