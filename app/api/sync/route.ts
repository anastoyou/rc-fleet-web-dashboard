import { NextResponse } from "next/server";
import { ensureTables, getHub, neonQuery } from "@/lib/hub";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const deviceId = (body.deviceId as string) || "CAR_001";
    const hub = getHub();
    hub.latestTelemetry.set(deviceId, body);
    hub.espLastSeenMs.set(deviceId, Date.now());

    await ensureTables();
    const res = await neonQuery<{ latest_cmd: Record<string, unknown> | null }>(
      `INSERT INTO rc_live_bus (device_id, latest_telemetry, tel_updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (device_id) DO UPDATE SET latest_telemetry = $2::jsonb, tel_updated_at = NOW()
       RETURNING CASE WHEN rc_live_bus.cmd_updated_at > NOW() - INTERVAL '2 seconds' THEN rc_live_bus.latest_cmd ELSE NULL END AS latest_cmd`,
      [deviceId, JSON.stringify(body)]
    );

    const cmd = res.rows[0]?.latest_cmd ?? null;
    return NextResponse.json({ ok: true, cmd });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
