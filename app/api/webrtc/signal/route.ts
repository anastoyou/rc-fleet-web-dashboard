import { NextResponse } from "next/server";
import { ensureTables, getHub, getIceServers, neonQuery } from "@/lib/hub";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const deviceId = url.searchParams.get("deviceId") || "CAR_001";
  const target = url.searchParams.get("target") === "camera" ? "camera" : "viewer";
  const afterId = Number(url.searchParams.get("afterId") || "0");

  try {
    await ensureTables();
    await neonQuery(`DELETE FROM rc_webrtc_signals WHERE created_at < NOW() - INTERVAL '30 seconds'`);
    const res = await neonQuery<{ id: number; payload: unknown }>(
      `SELECT id, payload FROM rc_webrtc_signals WHERE device_id = $1 AND target = $2 AND id > $3 ORDER BY id ASC LIMIT 50`,
      [deviceId, target, afterId]
    );
    return NextResponse.json({
      signals: res.rows,
      iceServers: getIceServers(),
    });
  } catch (err) {
    return NextResponse.json({ signals: [], iceServers: getIceServers(), error: String(err) });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      deviceId?: string;
      target?: "camera" | "viewer";
      payload?: unknown;
    };
    const deviceId = body.deviceId || "CAR_001";
    const target: "camera" | "viewer" = body.target === "camera" ? "camera" : "viewer";
    const payloadStr = JSON.stringify(body.payload ?? {});

    // Relay in-memory if peer is connected on this instance
    const hub = getHub();
    const room = hub.webrtcPeers.get(deviceId);
    if (room) {
      const set = target === "camera" ? room.camera : room.viewers;
      set.forEach((ws) => {
        if (ws.readyState === 1) ws.send(payloadStr);
      });
    }

    await ensureTables();
    await neonQuery(
      `INSERT INTO rc_webrtc_signals (device_id, target, payload) VALUES ($1, $2, $3::jsonb)`,
      [deviceId, target, payloadStr]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
