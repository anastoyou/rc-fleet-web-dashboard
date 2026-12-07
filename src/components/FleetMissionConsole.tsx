"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import mqtt, { MqttClient } from "mqtt";
import {
  BatteryCharging,
  BatteryFull,
  BatteryWarning,
  Broadcast,
  Camera,
  CloudCheck,
  Cpu,
  Flashlight,
  GameController,
  Lightning,
  Microphone,
  Path,
  PawPrint,
  PlugsConnected,
  Record,
  Robot,
  ShieldWarning,
  TerminalWindow,
  Users,
  WifiHigh,
} from "@phosphor-icons/react";
import {
  AutonomousMode,
  defaultTelemetry,
  DriveCommand,
  FLEET_VEHICLES,
  TerrainMode,
  VehicleTelemetry,
} from "@/types/fleet";
import { PointerStick } from "./PointerStick";

export function FleetMissionConsole() {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [nodeHost, setNodeHost] = useState("http://localhost:8765");
  const [mqttBrokerUrl, setMqttBrokerUrl] = useState("wss://c1f9e1d8.ala.us-east-1.emqxsl.com:8084/mqtt");
  const [mqttUser, setMqttUser] = useState("rcfleet");
  const [mqttPass, setMqttPass] = useState("RcFleet!2026#Mqtt");
  const [mqttConnected, setMqttConnected] = useState(false);

  const [telemetryMap, setTelemetryMap] = useState<Record<string, VehicleTelemetry>>(() => {
    const init: Record<string, VehicleTelemetry> = {};
    for (const v of FLEET_VEHICLES) init[v.deviceId] = defaultTelemetry(v);
    return init;
  });

  const [gamepadName, setGamepadName] = useState<string | null>(null);
  const [petInput, setPetInput] = useState("");
  const [petLog, setPetLog] = useState<string>("Ready for voice, text, or MCP pet commands.");
  const [mcpToolName, setMcpToolName] = useState("get_vehicle_telemetry");
  const [mcpArgsJson, setMcpArgsJson] = useState("{}");
  const [mcpOutput, setMcpOutput] = useState<string>("Click 'List MCP Tools' or 'Invoke Tool' to query RcMountedAiNode /mcp.");
  const [showConfigDrawer, setShowConfigDrawer] = useState(false);

  const stickLeftRef = useRef({ x: 0, y: 0 });
  const stickRightRef = useRef({ x: 0, y: 0 });
  const keysPressedRef = useRef<Set<string>>(new Set());
  const mqttRef = useRef<MqttClient | null>(null);
  const prevL1R1Ref = useRef(false);

  const activeSpec = FLEET_VEHICLES[selectedIdx];
  const activeTel = telemetryMap[activeSpec.deviceId] || defaultTelemetry(activeSpec);

  const sendDrive = useCallback(
    async (cmd: DriveCommand) => {
      if (mqttRef.current && mqttConnected) {
        mqttRef.current.publish(`rcfleet/${cmd.deviceId}/cmd`, JSON.stringify(cmd));
      }
      if (nodeHost.trim() && !(isRemoteHost && nodeHost.includes("localhost"))) {
        try {
          await fetch(`${nodeHost.replace(/\/$/, "")}/api/command`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(cmd),
          });
        } catch {
          // Offline or unreachable locally
        }
      }
    },
    [nodeHost, mqttConnected]
  );

  const sendConfig = useCallback(
    async (payload: Record<string, unknown>) => {
      const body = JSON.stringify({ deviceId: activeSpec.deviceId, ...payload });
      if (mqttRef.current && mqttConnected) {
        mqttRef.current.publish(`rcfleet/${activeSpec.deviceId}/config`, body);
      }
      if (nodeHost.trim() && !(isRemoteHost && nodeHost.includes("localhost"))) {
        try {
          await fetch(`${nodeHost.replace(/\/$/, "")}/api/config`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          });
        } catch {
          // Ignore transient network errors
        }
      }
    },
    [activeSpec.deviceId, nodeHost, mqttConnected]
  );

  const switchVehicle = useCallback(
    (nextIdx: number) => {
      const prevSpec = FLEET_VEHICLES[selectedIdx];
      void sendDrive({ deviceId: prevSpec.deviceId, steer: 0, throttle: 0 });
      setSelectedIdx((nextIdx + FLEET_VEHICLES.length) % FLEET_VEHICLES.length);
    },
    [selectedIdx, sendDrive]
  );

  // Poll Local Mounted AI Node (/api/status)
  useEffect(() => {
    let cancelled = false;
    const isRemoteHost = typeof window !== "undefined" && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1";
    if (isRemoteHost && nodeHost.includes("localhost")) return;
    const timer = setInterval(async () => {
      if (!nodeHost.trim()) return;
      try {
        const res = await fetch(`${nodeHost.replace(/\/$/, "")}/api/status`, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const tel = (await res.json()) as VehicleTelemetry;
        setTelemetryMap((prev) => ({
          ...prev,
          [tel.deviceId || "CAR_001"]: { ...tel, connectionTier: "LOCAL_LAN" },
        }));
      } catch {
        // Local node offline
      }
    }, 350);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [nodeHost]);

  // Keyboard WASD + Number 1-5 Vehicle Switch
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement)?.tagName)) return;
      const k = e.key.toLowerCase();
      if (k >= "1" && k <= "5") {
        switchVehicle(Number(k) - 1);
        return;
      }
      if (k === " ") {
        e.preventDefault();
        void sendDrive({ deviceId: activeSpec.deviceId, steer: 0, throttle: 0, eStop: true });
        return;
      }
      keysPressedRef.current.add(k);
    };
    const up = (e: KeyboardEvent) => {
      keysPressedRef.current.delete(e.key.toLowerCase());
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [activeSpec.deviceId, sendDrive, switchVehicle]);

  // 20 Hz Unified Gamepad + Keyboard + Pointer Stick Loop
  useEffect(() => {
    const loop = setInterval(() => {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = pads.find((p) => p && p.connected) || null;
      setGamepadName(pad ? pad.id : null);

      let padLx = 0,
        padLy = 0,
        padRx = 0,
        padRy = 0,
        padRt = 0,
        padLt = 0;

      if (pad) {
        const dz = (v: number) => (Math.abs(v) < 0.09 ? 0 : v);
        padLx = dz(pad.axes[0] || 0);
        padLy = dz(-(pad.axes[1] || 0));
        padRx = dz(pad.axes[2] || 0);
        padRy = dz(-(pad.axes[3] || 0));
        padLt = pad.buttons[6]?.value || 0;
        padRt = pad.buttons[7]?.value || 0;

        const l1r1 = Boolean(pad.buttons[4]?.pressed && pad.buttons[5]?.pressed);
        if (l1r1 && !prevL1R1Ref.current) {
          switchVehicle(selectedIdx + 1);
          pad.vibrationActuator?.playEffect("dual-rumble", {
            duration: 60,
            strongMagnitude: 0.5,
            weakMagnitude: 0.5,
          });
        }
        prevL1R1Ref.current = l1r1;

        if (pad.buttons[1]?.pressed) {
          void sendDrive({ deviceId: activeSpec.deviceId, steer: 0, throttle: 0, eStop: true });
          return;
        }
      }

      const keys = keysPressedRef.current;
      const keyThrottle = (keys.has("w") || keys.has("arrowup") ? 0.65 : 0) + (keys.has("s") || keys.has("arrowdown") ? -0.65 : 0);
      const keySteer = (keys.has("d") || keys.has("arrowright") ? 0.75 : 0) + (keys.has("a") || keys.has("arrowleft") ? -0.75 : 0);

      if (activeSpec.type === "EXCAVATOR_8M") {
        const stick = stickLeftRef.current.y || padLy || keyThrottle;
        const rotate = stickLeftRef.current.x || padLx || keySteer;
        const boom = stickRightRef.current.y || padRy;
        const bucket = stickRightRef.current.x || padRx;
        const tracks = padRt - padLt;
        if (stick || rotate || boom || bucket || tracks) {
          void sendDrive({
            deviceId: activeSpec.deviceId,
            arm: [boom, stick, bucket],
            baseRotate: rotate,
            leftTrack: tracks,
            rightTrack: tracks,
          });
        }
      } else {
        const throttle = stickLeftRef.current.y || (padRt || padLt ? padRt - padLt : padLy) || keyThrottle;
        const steer = stickRightRef.current.x || padLx || keySteer;
        if (throttle !== 0 || steer !== 0) {
          void sendDrive({
            deviceId: activeSpec.deviceId,
            steer,
            throttle,
            terrain: activeTel.terrain,
          });
        }
      }
    }, 60);

    return () => clearInterval(loop);
  }, [activeSpec, activeTel.terrain, selectedIdx, sendDrive, switchVehicle]);

  const connectCloudMqtt = () => {
    mqttRef.current?.end(true);
    if (!mqttBrokerUrl.trim()) {
      setMqttConnected(false);
      return;
    }
    const client = mqtt.connect(mqttBrokerUrl.trim(), {
      username: mqttUser || undefined,
      password: mqttPass || undefined,
      reconnectPeriod: 3000,
    });
    client.on("connect", () => {
      setMqttConnected(true);
      client.subscribe("rcfleet/+/telemetry");
      client.subscribe("rcfleet/+/camera");
    });
    client.on("close", () => setMqttConnected(false));
    client.on("message", (topic, payload) => {
      if (topic.endsWith("/camera")) {
        const blob = new Blob([new Uint8Array(payload)], { type: "image/jpeg" });
        const nextUrl = URL.createObjectURL(blob);
        setCloudFrameUrl((prevUrl) => {
          if (prevUrl && prevUrl.startsWith("blob:")) URL.revokeObjectURL(prevUrl);
          return nextUrl;
        });
        setTelemetryMap((prev) => ({
          ...prev,
          CAR_001: { ...prev.CAR_001, mountedPhoneOnline: true, cameraStreaming: true },
        }));
        return;
      }
      try {
        const tel = JSON.parse(payload.toString()) as Partial<VehicleTelemetry> & { deviceId: string };
        setTelemetryMap((prev) => ({
          ...prev,
          [tel.deviceId]: {
            ...prev[tel.deviceId],
            ...tel,
            connectionTier: "CLOUD_MQTTS",
            cloudConnected: true,
          },
        }));
      } catch {
        // Ignore non-JSON messages
      }
    });
    mqttRef.current = client;
  };

  const sendPetCommand = async (phrase: string) => {
    if (!phrase.trim()) return;
    try {
      const res = await fetch(`${nodeHost.replace(/\/$/, "")}/api/pet`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: phrase }),
      });
      const data = await res.json();
      setPetLog(data.reply || `Sent: ${phrase}`);
    } catch {
      setPetLog(`Dispatched offline/queued pet command: "${phrase}"`);
    }
  };

  const startBrowserVoicePet = () => {
    interface BrowserSpeechResultEvent {
      results?: { [index: number]: { [index: number]: { transcript?: string } } };
    }
    interface BrowserSpeechRecognizer {
      lang: string;
      onresult: ((ev: BrowserSpeechResultEvent) => void) | null;
      start: () => void;
    }
    type SpeechCtor = new () => BrowserSpeechRecognizer;
    const win = window as unknown as {
      SpeechRecognition?: SpeechCtor;
      webkitSpeechRecognition?: SpeechCtor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setPetLog("Browser Web Speech API unavailable; type pet command instead.");
      return;
    }
    const rec = new SpeechRec();
    rec.lang = "en-US";
    rec.onresult = (ev: BrowserSpeechResultEvent) => {
      const spoken = ev.results?.[0]?.[0]?.transcript || "";
      if (spoken) {
        setPetInput(spoken);
        void sendPetCommand(spoken);
      }
    };
    rec.start();
    setPetLog("Listening for pet command...");
  };

  const callMcpRpc = async (method: string, params: Record<string, unknown> = {}) => {
    try {
      const res = await fetch(`${nodeHost.replace(/\/$/, "")}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
      });
      const json = await res.json();
      setMcpOutput(JSON.stringify(json, null, 2));
    } catch (err) {
      setMcpOutput(`MCP connection error against ${nodeHost}/mcp: ${String(err)}`);
    }
  };

  const [isRemoteHost, setIsRemoteHost] = useState(false);
  const [cloudFrameUrl, setCloudFrameUrl] = useState<string | null>(null);

  useEffect(() => {
    setIsRemoteHost(window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1");
  }, []);

  useEffect(() => {
    if (mqttConnected || !isRemoteHost || !nodeHost.includes("localhost") || activeSpec.deviceId !== "CAR_001" || !activeTel.mountedPhoneOnline) {
      return;
    }
    let cancelled = false;
    let prevUrl: string | null = null;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/camera?deviceId=CAR_001&t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const blob = await res.blob();
        if (cancelled || blob.size === 0) return;
        const nextUrl = URL.createObjectURL(blob);
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        prevUrl = nextUrl;
        setCloudFrameUrl(nextUrl);
      } catch {
        // Ignore transient fetch errors
      }
    }, 250);
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (prevUrl) URL.revokeObjectURL(prevUrl);
    };
  }, [mqttConnected, isRemoteHost, nodeHost, activeSpec.deviceId, activeTel.mountedPhoneOnline]);

  const mjpegUrl = isRemoteHost && nodeHost.includes("localhost")
    ? (cloudFrameUrl || "/api/camera?deviceId=CAR_001")
    : `${nodeHost.replace(/\/$/, "")}/stream.mjpg`;

  return (
    <div className="min-h-[100dvh] flex flex-col bg-zinc-950 text-zinc-100">
      {/* Single-Line Top Fleet Tactical Bar */}
      <header className="h-16 border-b border-zinc-800/90 bg-zinc-900/80 backdrop-blur px-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
            <Robot size={20} weight="duotone" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight">RC Fleet Mission Console</div>
            <div className="text-[11px] font-mono text-zinc-400">
              {gamepadName ? `Pad: ${gamepadName.slice(0, 26)} (L1+R1 Switch)` : "WASD + Touch + Voice + MCP"}
            </div>
          </div>
        </div>

        {/* Instant 0ms 5-Vehicle Switcher */}
        <nav className="hidden lg:flex items-center gap-1.5 bg-zinc-950 p-1.5 rounded-xl border border-zinc-800">
          {FLEET_VEHICLES.map((v, idx) => {
            const t = telemetryMap[v.deviceId];
            const active = idx === selectedIdx;
            const online = t?.connectionTier !== "OFFLINE";
            return (
              <button
                key={v.deviceId}
                onClick={() => switchVehicle(idx)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold transition active:scale-[0.98] flex items-center gap-2 ${
                  active
                    ? "bg-emerald-500 text-zinc-950"
                    : "text-zinc-300 hover:bg-zinc-800/80"
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${online ? (active ? "bg-zinc-950" : "bg-emerald-400") : "bg-zinc-600"}`} />
                <span>{v.deviceId}</span>
                <span className={active ? "text-zinc-900" : "text-zinc-500"}>{t?.battPct ?? "--"}%</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowConfigDrawer((s) => !s)}
            className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium flex items-center gap-1.5 transition active:scale-[0.98]"
          >
            <PlugsConnected size={16} />
            <span>Link / Cloud</span>
          </button>
          <button
            onClick={() => void sendDrive({ deviceId: activeSpec.deviceId, steer: 0, throttle: 0, eStop: true })}
            className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold tracking-wide flex items-center gap-1.5 transition active:scale-[0.98]"
          >
            <ShieldWarning size={16} weight="bold" />
            <span>E-STOP</span>
          </button>
        </div>
      </header>

      {/* Connection & 3-Method Priority Wi-Fi / HiveMQ Cloud Bar */}
      {showConfigDrawer && (
        <section className="border-b border-zinc-800 bg-zinc-900/95 px-6 py-4 grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-zinc-300">Mounted AI Node HTTP / MCP URL</label>
            <input
              value={nodeHost}
              onChange={(e) => setNodeHost(e.target.value)}
              className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-100"
            />
            <span className="text-[11px] text-zinc-400">Use http://localhost:8765 (ADB) or http://&lt;phone-ip&gt;:8765</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-zinc-300">HiveMQ Cloud WSS Broker URL</label>
            <input
              value={mqttBrokerUrl}
              onChange={(e) => setMqttBrokerUrl(e.target.value)}
              placeholder="wss://xxxx.s1.eu.hivemq.cloud:8884/mqtt"
              className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-100 placeholder:text-zinc-600"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-zinc-300">Cloud Credentials</label>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={mqttUser}
                onChange={(e) => setMqttUser(e.target.value)}
                placeholder="Username"
                className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-100 placeholder:text-zinc-600"
              />
              <input
                type="password"
                value={mqttPass}
                onChange={(e) => setMqttPass(e.target.value)}
                placeholder="Password"
                className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-100 placeholder:text-zinc-600"
              />
            </div>
          </div>
          <div className="flex items-end gap-2">
            <button
              onClick={connectCloudMqtt}
              className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition active:scale-[0.98]"
            >
              {mqttConnected ? "Cloud Connected" : "Connect Cloud"}
            </button>
          </div>
        </section>
      )}

      {/* Main Responsive Mission Grid */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left / Center Primary Viewport & Control Deck (8 cols) */}
        <div className="lg:col-span-8 flex flex-col gap-4">
          {/* Live FPV Video / Vehicle Stage */}
          <div className="relative rounded-2xl bg-zinc-900 border border-zinc-800 overflow-hidden min-h-[340px] flex flex-col justify-between">
            {activeSpec.deviceId === "CAR_001" && (activeTel.mountedPhoneOnline || cloudFrameUrl !== null) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={mjpegUrl}
                alt="CAR_001 Live Redmi Note 7 Camera Stream"
                className="absolute inset-0 w-full h-full object-cover"
              />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-zinc-400 p-6 text-center">
                <Camera size={36} className="text-zinc-600" />
                <div className="text-sm font-semibold text-zinc-200">
                  {activeSpec.displayName} ({activeSpec.deviceId})
                </div>
                <div className="text-xs font-mono text-zinc-400 max-w-md">
                  {activeSpec.hasMountedPhone
                    ? `Waiting for RcMountedAiNode stream at ${mjpegUrl}`
                    : "Telemetry-only vehicle (No mounted camera phone — direct ESP32 control ready)"}
                </div>
              </div>
            )}

            {/* Top HUD Telemetry Overlay */}
            <div className="relative z-10 p-3 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-zinc-950/90 to-transparent">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-1 rounded-full bg-zinc-900/90 border border-zinc-700 text-[11px] font-mono font-semibold flex items-center gap-1.5">
                  <WifiHigh size={14} className="text-emerald-400" />
                  {activeTel.connectionTier} • {activeTel.wifiSsid} ({activeTel.rssiDbm} dBm)
                </span>
                <span className="px-2.5 py-1 rounded-full bg-zinc-900/90 border border-zinc-700 text-[11px] font-mono font-semibold flex items-center gap-1.5">
                  {activeTel.isExternalChargerPlugged ? (
                    <BatteryCharging size={15} className="text-amber-400" />
                  ) : activeTel.battState === "LOW" || activeTel.battState === "CRITICAL" ? (
                    <BatteryWarning size={15} className="text-red-400" />
                  ) : (
                    <BatteryFull size={15} className="text-emerald-400" />
                  )}
                  {activeTel.battV.toFixed(2)}V ({activeTel.battPct}% • {activeTel.battState})
                </span>
                {activeSpec.hasMountedPhone && (
                  <span className="px-2.5 py-1 rounded-full bg-zinc-900/90 border border-zinc-700 text-[11px] font-mono font-semibold flex items-center gap-1.5">
                    <Cpu size={14} className="text-emerald-400" />
                    Phone {activeTel.phoneBattPct}% {activeTel.phoneCharging ? "⚡" : ""} • {activeTel.rootGranted ? "Magisk Root" : "User"}
                  </span>
                )}
              </div>

              {activeSpec.hasMountedPhone && (
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => void sendConfig({ torchOn: !activeTel.torchOn })}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono border transition ${
                      activeTel.torchOn
                        ? "bg-amber-400 text-zinc-950 border-amber-300 font-bold"
                        : "bg-zinc-900/90 text-zinc-200 border-zinc-700"
                    }`}
                  >
                    <Flashlight size={14} className="inline mr-1" />
                    Torch
                  </button>
                  <button
                    onClick={() => void sendConfig({ dvrRecording: !activeTel.dvrRecording })}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono border transition ${
                      activeTel.dvrRecording
                        ? "bg-red-600 text-white border-red-400 font-bold"
                        : "bg-zinc-900/90 text-zinc-200 border-zinc-700"
                    }`}
                  >
                    <Record size={14} className="inline mr-1" />
                    DVR
                  </button>
                  <button
                    onClick={() => void sendConfig({ chargeRelay: !activeTel.phoneChargeRelayOn })}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono border transition ${
                      activeTel.phoneChargeRelayOn
                        ? "bg-emerald-500 text-zinc-950 border-emerald-400 font-bold"
                        : "bg-zinc-900/90 text-zinc-200 border-zinc-700"
                    }`}
                  >
                    <Lightning size={14} className="inline mr-1" />
                    PD65W
                  </button>
                </div>
              )}
            </div>

            {/* Bottom ToF Radar & IMU Strip */}
            <div className="relative z-10 p-3 bg-gradient-to-t from-zinc-950/95 to-transparent flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <div className="flex items-center gap-3 text-zinc-300">
                <span>ToF Front: <strong>{activeTel.tofMm?.[0] ?? 0}mm</strong></span>
                <span>Rear: <strong>{activeTel.tofMm?.[1] ?? 0}mm</strong></span>
                <span>L/R: <strong>{activeTel.tofMm?.[2] ?? 0}/{activeTel.tofMm?.[3] ?? 0}mm</strong></span>
                <span>Cliff: <strong>{activeTel.tofMm?.[4] ?? 0}mm</strong></span>
              </div>
              <div className="text-zinc-400">
                Pitch {activeTel.pitchDeg}° • Roll {activeTel.rollDeg}° • Mode: <span className="text-emerald-400 font-semibold">{activeTel.activeMode}</span>
              </div>
            </div>
          </div>

          {/* Autonomous Mode Strip + Dual Tactile Control Deck */}
          <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex flex-col gap-4">
            {activeSpec.type !== "EXCAVATOR_8M" ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ["MANUAL", "Manual Drive", GameController],
                        ["ROAM_NO_HIT", "Auto Wall-Avoid", Broadcast],
                        ["PERSON_FOLLOW", "Follow Person", Users],
                        ["LINE_FOLLOW_CAM", "Line Follow", Path],
                      ] as const
                    ).map(([modeKey, label, Icon]) => {
                      const active = activeTel.activeMode === modeKey;
                      return (
                        <button
                          key={modeKey}
                          onClick={() => void sendConfig({ aiMode: modeKey as AutonomousMode })}
                          className={`px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 border transition active:scale-[0.98] ${
                            active
                              ? "bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold"
                              : "bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-zinc-700"
                          }`}
                        >
                          <Icon size={15} />
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {(["CRAWL", "BALANCED", "TRACK"] as TerrainMode[]).map((tm) => (
                      <button
                        key={tm}
                        onClick={() =>
                          setTelemetryMap((prev) => ({
                            ...prev,
                            [activeSpec.deviceId]: { ...activeTel, terrain: tm },
                          }))
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border ${
                          activeTel.terrain === tm
                            ? "bg-zinc-200 text-zinc-950 border-zinc-100 font-bold"
                            : "bg-zinc-950 text-zinc-400 border-zinc-800"
                        }`}
                      >
                        {tm}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-around py-2">
                  <PointerStick
                    label="THROTTLE"
                    sublabel="W / S or Left Stick"
                    onMove={(x, y) => {
                      stickLeftRef.current = { x, y };
                    }}
                  />
                  <div className="hidden sm:flex flex-col items-center gap-2 px-4 text-center">
                    <div className="text-2xl font-mono font-bold text-emerald-400">
                      {activeTel.faceMood === "CHARGING"
                        ? "⚡ ◡ ⚡"
                        : activeTel.faceMood === "LOVE_FOLLOW"
                        ? "♥ ◡ ♥"
                        : activeTel.faceMood === "LOW_BATT"
                        ? "; _ ;"
                        : "^ ◡ ^"}
                    </div>
                    <div className="text-xs font-mono text-zinc-400">{activeTel.lastPetCommand}</div>
                  </div>
                  <PointerStick
                    label="STEERING"
                    sublabel={activeSpec.maxSteerPwmPct < 100 ? `Capped <=${activeSpec.maxSteerPwmPct}% PWM` : "A / D or Right Stick"}
                    onMove={(x, y) => {
                      stickRightRef.current = { x, y };
                    }}
                  />
                </div>
              </>
            ) : (
              /* 8-Motor Excavator Cockpit */
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold">EXCAVATOR_001 • 8-Motor ISO Hydraulics & Pogo Tool</div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void sendDrive({ deviceId: "EXCAVATOR_001", tool: [0.85, 0], durationMs: 500 })}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-mono"
                    >
                      Hook Latch +
                    </button>
                    <button
                      onClick={() => void sendDrive({ deviceId: "EXCAVATOR_001", tool: [0, 0.62], durationMs: 600 })}
                      className="px-3 py-1.5 rounded-lg bg-emerald-500 text-zinc-950 font-semibold text-xs font-mono"
                    >
                      Pogo Tool (62% Cap)
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-around py-2">
                  <PointerStick
                    label="STICK & CABIN ROTATE"
                    sublabel="ISO Left Lever"
                    onMove={(x, y) => {
                      stickLeftRef.current = { x, y };
                    }}
                  />
                  <PointerStick
                    label="BOOM & BUCKET"
                    sublabel="ISO Right Lever (6V Rail)"
                    onMove={(x, y) => {
                      stickRightRef.current = { x, y };
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Pet Voice Companion & Live Onboard MCP Inspector (4 cols) */}
        <div className="lg:col-span-4 flex flex-col gap-4">
          {/* Robot Pet Mode Card */}
          <section className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <PawPrint size={18} className="text-emerald-400" />
                <span>Robot Pet Command Center</span>
              </div>
              <button
                onClick={startBrowserVoicePet}
                className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-medium flex items-center gap-1 hover:bg-emerald-500/25 transition"
              >
                <Microphone size={14} />
                <span>Speak</span>
              </button>
            </div>

            <div className="flex gap-2">
              <input
                value={petInput}
                onChange={(e) => setPetInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void sendPetCommand(petInput);
                }}
                placeholder="Say: Come here, Follow me, Dance, Stay..."
                className="flex-1 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500"
              />
              <button
                onClick={() => void sendPetCommand(petInput)}
                className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition active:scale-[0.98]"
              >
                Send
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {["Come here", "Follow me", "Explore", "Good boy", "Spin dance", "Sleep"].map((preset) => (
                <button
                  key={preset}
                  onClick={() => void sendPetCommand(preset)}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 transition active:scale-[0.98]"
                >
                  {preset}
                </button>
              ))}
            </div>

            <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 px-3 py-2 text-xs font-mono text-zinc-300">
              {petLog}
            </div>
          </section>

          {/* Live Onboard MCP Server Inspector */}
          <section className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex-1 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <TerminalWindow size={18} className="text-emerald-400" />
                <span>Attached Mobile MCP Server</span>
              </div>
              <span className="text-[11px] font-mono text-zinc-400">/mcp :8765</span>
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => void callMcpRpc("tools/list")}
                className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium transition active:scale-[0.98]"
              >
                List MCP Tools
              </button>
              <button
                onClick={() => {
                  let parsed: Record<string, unknown> = {};
                  try {
                    parsed = JSON.parse(mcpArgsJson || "{}");
                  } catch {
                    // Use empty object if malformed
                  }
                  void callMcpRpc("tools/call", { name: mcpToolName, arguments: parsed });
                }}
                className="flex-1 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition active:scale-[0.98]"
              >
                Invoke Tool
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-mono text-zinc-400">MCP Tool Name</label>
              <select
                value={mcpToolName}
                onChange={(e) => setMcpToolName(e.target.value)}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-200"
              >
                <option value="get_vehicle_telemetry">get_vehicle_telemetry</option>
                <option value="list_fleet_vehicles">list_fleet_vehicles</option>
                <option value="perform_pet_behavior">perform_pet_behavior</option>
                <option value="set_autonomous_mode">set_autonomous_mode</option>
                <option value="speak_on_car">speak_on_car</option>
                <option value="drive_safe_step">drive_safe_step</option>
                <option value="control_phone_hardware">control_phone_hardware</option>
                <option value="capture_camera_snapshot">capture_camera_snapshot</option>
                <option value="emergency_stop_all">emergency_stop_all</option>
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-mono text-zinc-400">Arguments (JSON)</label>
              <input
                value={mcpArgsJson}
                onChange={(e) => setMcpArgsJson(e.target.value)}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-200"
              />
            </div>

            <pre className="flex-1 min-h-[160px] max-h-[250px] overflow-auto rounded-xl bg-zinc-950 border border-zinc-800 p-3 text-[11px] font-mono text-emerald-300/90 leading-relaxed">
              {mcpOutput}
            </pre>

            <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500">
              <span className="flex items-center gap-1">
                <CloudCheck size={14} className={mqttConnected ? "text-emerald-400" : "text-zinc-600"} />
                {mqttConnected ? "HiveMQ WSS Online" : "Local HTTP/MCP Direct"}
              </span>
              <span>ESP32 Safety Gate Active</span>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
