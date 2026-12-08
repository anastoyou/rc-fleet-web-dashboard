import { NextResponse } from "next/server";
import { ensureTables, getHub, neonQuery } from "@/lib/hub";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const deviceId = url.searchParams.get("deviceId") || "CAR_001";
  const hub = getHub();
  const lastSeen = hub.espLastSeenMs.get(deviceId) ?? 0;
  let espOnline = (hub.espControlSockets.get(deviceId)?.size ?? 0) > 0 && Date.now() - lastSeen < 7000;
  let telemetry = hub.latestTelemetry.get(deviceId) ?? null;

  if (!espOnline) {
    try {
      await ensureTables();
      const res = await neonQuery<{ latest_telemetry: Record<string, unknown> | null }>(
        `SELECT latest_telemetry FROM rc_live_bus WHERE device_id = $1 AND tel_updated_at > NOW() - INTERVAL '5 seconds'`,
        [deviceId]
      );
      if (res.rows[0]) {
        espOnline = true;
        telemetry = res.rows[0].latest_telemetry ?? telemetry;
      }
    } catch {
      // ignore transient DB error
    }
  }

  return NextResponse.json({
    deviceId,
    espOnline,
    telemetry,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const deviceId = (body.deviceId as string) || "CAR_001";
    const text = JSON.stringify(body);
    const hub = getHub();
    const espPeers = hub.espControlSockets.get(deviceId);
    if (espPeers && espPeers.size > 0) {
      espPeers.forEach((ws) => {
        if (ws.readyState === 1) ws.send(text);
      });
    } else {
      await ensureTables();
      await neonQuery(
        `INSERT INTO rc_live_bus (device_id, latest_cmd, cmd_updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (device_id) DO UPDATE SET latest_cmd = $2::jsonb, cmd_updated_at = NOW()`,
        [deviceId, text]
      );
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
