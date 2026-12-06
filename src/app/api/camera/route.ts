import { NextRequest, NextResponse } from "next/server";

const frameStore = new Map<string, { data: Uint8Array; ts: number }>();

export async function POST(req: NextRequest) {
  const deviceId = req.nextUrl.searchParams.get("deviceId") || "CAR_001";
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength === 0) {
    return NextResponse.json({ ok: false, error: "Empty frame" }, { status: 400 });
  }
  frameStore.set(deviceId, { data: buf, ts: Date.now() });
  return NextResponse.json({ ok: true, bytes: buf.byteLength });
}

export async function GET(req: NextRequest) {
  const deviceId = req.nextUrl.searchParams.get("deviceId") || "CAR_001";
  const entry = frameStore.get(deviceId);
  if (!entry || Date.now() - entry.ts > 15000) {
    return new NextResponse("No frame yet", { status: 503 });
  }
  return new NextResponse(Buffer.from(entry.data), {
    status: 200,
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}
