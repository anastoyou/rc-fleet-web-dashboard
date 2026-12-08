import { connection } from "next/server";
import { upgradeWebSocket, type WebSocketData } from "@vercel/functions";
import type { WebSocket } from "ws";
import { ensureTables, getHub, getIceServers, neonQuery } from "@/lib/hub";

function safeSend(ws: WebSocket, data: string) {
  if (ws.readyState === 1) ws.send(data);
}

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  const role = url.searchParams.get("role") === "camera" ? "camera" : "viewer";
  const deviceId = url.searchParams.get("deviceId") || "CAR_001";

  return upgradeWebSocket((ws) => {
    const hub = getHub();
    let room = hub.webrtcPeers.get(deviceId);
    if (!room) {
      room = { camera: new Set(), viewers: new Set() };
      hub.webrtcPeers.set(deviceId, room);
    }

    const mySet = role === "camera" ? room.camera : room.viewers;
    mySet.add(ws);

    safeSend(ws, JSON.stringify({ type: "ice-config", iceServers: getIceServers() }));

    if (role === "viewer" && room.camera.size > 0) {
      safeSend(ws, JSON.stringify({ type: "camera-ready", deviceId }));
    } else if (role === "camera" && room.viewers.size > 0) {
      safeSend(ws, JSON.stringify({ type: "viewer-ready", deviceId }));
    }

    ws.on("message", (raw: WebSocketData) => {
      const text = typeof raw === "string" ? raw : raw.toString();
      if (!text || text === "ping") {
        if (text === "ping") safeSend(ws, "pong");
        return;
      }

      const targetRole: "camera" | "viewer" = role === "camera" ? "viewer" : "camera";
      const targets = targetRole === "camera" ? room!.camera : room!.viewers;
      targets.forEach((t) => safeSend(t, text));

      // Also persist to Neon for cross-instance WebRTC signaling reliability
      ensureTables()
        .then(() =>
          neonQuery(
            `INSERT INTO rc_webrtc_signals (device_id, target, payload) VALUES ($1, $2, $3::jsonb)`,
            [deviceId, targetRole, text]
          )
        )
        .catch(() => {});
    });

    const cleanup = () => {
      mySet.delete(ws);
      if (role === "camera" && room!.camera.size === 0) {
        const msg = JSON.stringify({ type: "camera-offline", deviceId });
        room!.viewers.forEach((v) => safeSend(v, msg));
      }
    };

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });
}
