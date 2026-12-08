"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

interface EspTelemetry {
  type?: string;
  deviceId?: string;
  battV?: number;
  battPct?: number;
  ip?: string;
  ssid?: string;
  rssi?: number;
  mode?: string;
  ws?: boolean;
  phoneOnline?: boolean;
  phoneBatt?: number;
  chargeRelay?: boolean;
  eStop?: boolean;
  steer?: number;
  throttle?: number;
  lat?: number;
  lng?: number;
  online?: boolean;
}

const DEFAULT_ICE: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

export default function RcControllerPage() {
  // === 1. Independent Vehicle Control WebSocket State ===
  const [wsConnected, setWsConnected] = useState(false);
  const [espOnline, setEspOnline] = useState(false);
  const [telemetry, setTelemetry] = useState<EspTelemetry>({});
  const [eStopLatched, setEStopLatched] = useState(false);

  const steerRef = useRef(0);
  const throttleRef = useRef(0);
  const [uiSteer, setUiSteer] = useState(0);
  const [uiThrottle, setUiThrottle] = useState(0);
  const seqRef = useRef(1);
  const controlWsRef = useRef<WebSocket | null>(null);
  const lastEspSeenRef = useRef(0);

  // === 2. Independent WebRTC Video State ===
  const [camState, setCamState] = useState<"OFFLINE" | "CONNECTING" | "LIVE">("OFFLINE");
  const [camDetail, setCamDetail] = useState("Waiting for camera node...");
  const [torchOn, setTorchOn] = useState(false);
  const [frontCam, setFrontCam] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [turnUrl, setTurnUrl] = useState("");
  const [turnUser, setTurnUser] = useState("");
  const [turnPass, setTurnPass] = useState("");
  const turnUrlRef = useRef("");
  const turnUserRef = useRef("");
  const turnPassRef = useRef("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE);
  const afterSignalIdRef = useRef(0);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      const savedUrl = localStorage.getItem("rc_turn_url") || "";
      const savedUser = localStorage.getItem("rc_turn_user") || "";
      const savedPass = localStorage.getItem("rc_turn_pass") || "";
      setTurnUrl(savedUrl);
      setTurnUser(savedUser);
      setTurnPass(savedPass);
      turnUrlRef.current = savedUrl;
      turnUserRef.current = savedUser;
      turnPassRef.current = savedPass;
    } catch {
      // ignore storage errors
    }
  }, []);

  // --- Send Control Command over WebSocket ---
  const sendControlJson = useCallback((obj: Record<string, unknown>) => {
    const ws = controlWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }, []);

  // --- Independent Control WebSocket Connection + Exponential Backoff ---
  useEffect(() => {
    let closed = false;
    let retryMs = 500;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/api/ws/control?role=controller&deviceId=CAR_001`);
      controlWsRef.current = ws;

      ws.onopen = () => {
        retryMs = 500;
        setWsConnected(true);
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send("ping");
        }, 10000);
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string" || ev.data === "pong") return;
        try {
          const data = JSON.parse(ev.data) as EspTelemetry & { telemetry?: EspTelemetry };
          if (data.type === "esp_status") {
            const online = Boolean(data.online);
            setEspOnline(online);
            if (online) lastEspSeenRef.current = Date.now();
          } else if (data.type === "cached_telemetry" && data.telemetry) {
            setTelemetry(data.telemetry);
          } else if (data.type === "telemetry" || data.battV !== undefined) {
            lastEspSeenRef.current = Date.now();
            setEspOnline(true);
            setTelemetry(data);
          }
        } catch {
          // ignore malformed
        }
      };

      const onDrop = () => {
        setWsConnected(false);
        setEspOnline(false);
        if (pingTimer) clearInterval(pingTimer);
        if (!closed) {
          timer = setTimeout(connect, retryMs);
          retryMs = Math.min(retryMs * 2, 5000);
        }
      };

      ws.onclose = onDrop;
      ws.onerror = () => ws.close();
    };

    connect();
    const watchdog = setInterval(() => {
      if (lastEspSeenRef.current > 0 && Date.now() - lastEspSeenRef.current > 5000) {
        setEspOnline(false);
      }
    }, 1000);
    return () => {
      closed = true;
      clearInterval(watchdog);
      if (timer) clearTimeout(timer);
      if (pingTimer) clearInterval(pingTimer);
      controlWsRef.current?.close();
    };
  }, []);

  // --- 20 Hz Drive Loop (independent of WebRTC) ---
  useEffect(() => {
    const iv = setInterval(() => {
      if (eStopLatched) return;
      const s = steerRef.current;
      const t = throttleRef.current;
      if (Math.abs(s) > 0.02 || Math.abs(t) > 0.02) {
        sendControlJson({
          type: "drive",
          deviceId: "CAR_001",
          seq: seqRef.current++,
          steer: Number(s.toFixed(2)),
          throttle: Number(t.toFixed(2)),
          eStop: false,
        });
      }
    }, 50);
    return () => clearInterval(iv);
  }, [eStopLatched, sendControlJson]);

  const triggerEStop = useCallback(() => {
    setEStopLatched(true);
    steerRef.current = 0;
    throttleRef.current = 0;
    setUiSteer(0);
    setUiThrottle(0);
    const pkt = { type: "estop", deviceId: "CAR_001", steer: 0, throttle: 0, eStop: true };
    sendControlJson(pkt);
    setTimeout(() => sendControlJson(pkt), 60);
    setTimeout(() => sendControlJson(pkt), 140);
  }, [sendControlJson]);

  const resumeDrive = useCallback(() => {
    setEStopLatched(false);
    sendControlJson({ type: "drive", deviceId: "CAR_001", steer: 0, throttle: 0, eStop: false });
  }, [sendControlJson]);

  // --- Independent WebRTC Signaling (REST + Neon, instance-independent) + PeerConnection ---
  const sidRef = useRef(Math.random().toString(36).slice(2, 10));
  const seenCandRef = useRef<Set<string>>(new Set());
  const lastOfferSdpRef = useRef("");
  const pollingBusyRef = useRef(false);

  const sendWebRtcSignal = useCallback(async (payload: Record<string, unknown>) => {
    try {
      await fetch("/api/webrtc/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: "CAR_001",
          target: "camera",
          payload: { ...payload, sid: sidRef.current },
        }),
      });
    } catch {
      // ignore transient network errors
    }
  }, []);

  const clearPeerTimers = useCallback(() => {
    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
  }, []);

  const teardownPeer = useCallback(
    (rotateSid = false, detail = "Waiting for camera node...") => {
      clearPeerTimers();
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      pendingCandidatesRef.current = [];
      seenCandRef.current.clear();
      lastOfferSdpRef.current = "";
      if (rotateSid) {
        sidRef.current = Math.random().toString(36).slice(2, 10);
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setCamState("OFFLINE");
      setCamDetail(detail);
    },
    [clearPeerTimers]
  );

  const handleIncomingSignal = useCallback(
    async (msg: Record<string, unknown>) => {
      const type = msg.type as string | undefined;
      const msgSid = msg.sid as string | undefined;
      if ((type === "offer" || type === "candidate") && msgSid && msgSid !== sidRef.current) {
        return; // stale signal from an older viewer session
      }
      if (type === "camera-offline") {
        teardownPeer(true, "Camera node offline");
        return;
      }
      if (type === "camera-ready") {
        if (pcRef.current?.connectionState !== "connected") {
          setCamState((s) => (s === "LIVE" ? s : "CONNECTING"));
          setCamDetail("Camera detected — requesting stream...");
          await sendWebRtcSignal({ type: "viewer-ready", deviceId: "CAR_001" });
        }
        return;
      }
      if (type === "offer" && typeof msg.sdp === "string") {
        if (msg.sdp === lastOfferSdpRef.current) return;
        lastOfferSdpRef.current = msg.sdp;
        clearPeerTimers();
        if (pcRef.current) {
          pcRef.current.close();
          pcRef.current = null;
        }
        seenCandRef.current.clear();
        setCamState("CONNECTING");
        setCamDetail("Offer received — negotiating ICE...");
        const servers = [...iceServersRef.current];
        const customUrl = turnUrlRef.current.trim();
        if (customUrl) {
          servers.push({
            urls: customUrl,
            username: turnUserRef.current.trim() || undefined,
            credential: turnPassRef.current.trim() || undefined,
          });
        }
        const pc = new RTCPeerConnection({ iceServers: servers });
        pcRef.current = pc;

        connectTimeoutRef.current = setTimeout(() => {
          if (pc !== pcRef.current) return;
          if (pc.connectionState !== "connected" && pc.iceConnectionState !== "connected" && pc.iceConnectionState !== "completed") {
            const hasTurn = Boolean(turnUrlRef.current.trim()) || iceServersRef.current.some((s) => String(s.urls).startsWith("turn"));
            teardownPeer(
              true,
              hasTurn ? "ICE handshake timed out — retrying..." : "ICE timed out — add TURN in Settings if on different networks"
            );
          }
        }, 15000);

        const markLiveIfReady = () => {
          if (pc !== pcRef.current) return;
          const iceOk = pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed";
          const connOk = pc.connectionState === "connected";
          if (connOk || iceOk) {
            clearPeerTimers();
            setCamState("LIVE");
            setCamDetail("Live");
            videoRef.current?.play().catch(() => {});
          }
        };

        pc.ontrack = (ev) => {
          const video = videoRef.current;
          if (!video) return;
          const stream = ev.streams[0] ?? new MediaStream([ev.track]);
          video.srcObject = stream;
          video.muted = true;
          video.play().catch(() => {});
          markLiveIfReady();
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            sendWebRtcSignal({
              type: "candidate",
              candidate: ev.candidate.candidate,
              sdpMid: ev.candidate.sdpMid,
              sdpMLineIndex: ev.candidate.sdpMLineIndex,
            });
          }
        };

        pc.oniceconnectionstatechange = () => {
          if (pc !== pcRef.current) return;
          const iceState = pc.iceConnectionState;
          if (iceState === "connected" || iceState === "completed") {
            markLiveIfReady();
          } else if (iceState === "disconnected") {
            setCamDetail("ICE disconnected — recovering...");
            if (!disconnectTimerRef.current) {
              disconnectTimerRef.current = setTimeout(() => {
                if (pc === pcRef.current && pc.iceConnectionState === "disconnected") {
                  teardownPeer(true, "ICE connection lost — retrying...");
                }
              }, 4000);
            }
          } else if (iceState === "failed" || iceState === "closed") {
            const hasTurn = Boolean(turnUrlRef.current.trim()) || iceServersRef.current.some((s) => String(s.urls).startsWith("turn"));
            teardownPeer(
              true,
              hasTurn ? "ICE failed — retrying..." : "ICE failed — configure TURN in Settings for cross-network video"
            );
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc !== pcRef.current) return;
          if (pc.connectionState === "connected") {
            markLiveIfReady();
          } else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
            teardownPeer(true, "WebRTC connection closed — retrying...");
          }
        };

        await pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
        for (const c of pendingCandidatesRef.current) {
          await pc.addIceCandidate(c).catch(() => {});
        }
        pendingCandidatesRef.current = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await sendWebRtcSignal({ type: "answer", sdp: answer.sdp });
        return;
      }
      if (type === "candidate" && typeof msg.candidate === "string") {
        if (seenCandRef.current.has(msg.candidate)) return;
        seenCandRef.current.add(msg.candidate);
        const cand: RTCIceCandidateInit = {
          candidate: msg.candidate,
          sdpMid: (msg.sdpMid as string) ?? "0",
          sdpMLineIndex: (msg.sdpMLineIndex as number) ?? 0,
        };
        if (pcRef.current && pcRef.current.remoteDescription) {
          await pcRef.current.addIceCandidate(cand).catch(() => {});
        } else {
          pendingCandidatesRef.current.push(cand);
        }
      }
    },
    [clearPeerTimers, sendWebRtcSignal, teardownPeer]
  );

  useEffect(() => {
    let closed = false;
    let lastViewerReadyMs = 0;

    // Announce this viewer immediately, then keep announcing every 4s until video is LIVE
    const announce = () => {
      const state = pcRef.current?.connectionState;
      if (state === "connected") return;
      const now = Date.now();
      if (now - lastViewerReadyMs < 3500) return;
      lastViewerReadyMs = now;
      sendWebRtcSignal({ type: "viewer-ready", deviceId: "CAR_001" });
    };
    announce();
    const announceTimer = setInterval(announce, 1000);

    const pollTimer = setInterval(async () => {
      if (closed || pollingBusyRef.current) return;
      pollingBusyRef.current = true;
      try {
        const res = await fetch(
          `/api/webrtc/signal?deviceId=CAR_001&target=viewer&afterId=${afterSignalIdRef.current}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          signals?: Array<{ id: number | string; payload: Record<string, unknown> }>;
          iceServers?: RTCIceServer[];
        };
        if (Array.isArray(data.iceServers)) {
          iceServersRef.current = data.iceServers;
        }
        if (Array.isArray(data.signals)) {
          for (const s of data.signals) {
            const id = Number(s.id);
            afterSignalIdRef.current = Math.max(afterSignalIdRef.current, id);
            await handleIncomingSignal(s.payload);
          }
        }
      } catch {
        // ignore
      } finally {
        pollingBusyRef.current = false;
      }
    }, 700);

    return () => {
      closed = true;
      clearInterval(announceTimer);
      clearInterval(pollTimer);
      teardownPeer();
    };
  }, [handleIncomingSignal, sendWebRtcSignal, teardownPeer]);

  // --- Desktop Keyboard Fallback (WASD / Arrows + Space E-STOP) ---
  useEffect(() => {
    const keys = new Set<string>();
    const updateFromKeys = () => {
      let t = 0;
      let s = 0;
      if (keys.has("KeyW") || keys.has("ArrowUp")) t += 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) t -= 1;
      if (keys.has("KeyA") || keys.has("ArrowLeft")) s -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) s += 1;
      throttleRef.current = t;
      steerRef.current = s;
      setUiThrottle(t);
      setUiSteer(s);
      if (t === 0 && s === 0 && !eStopLatched) {
        sendControlJson({ type: "drive", deviceId: "CAR_001", steer: 0, throttle: 0, eStop: false });
      }
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        triggerEStop();
        return;
      }
      if (!keys.has(e.code)) {
        keys.add(e.code);
        updateFromKeys();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (keys.delete(e.code)) updateFromKeys();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [eStopLatched, sendControlJson, triggerEStop]);

  // --- Multi-Touch Steering Pad (Left) ---
  const handleSteerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const norm = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const clamped = Math.max(-1, Math.min(1, norm));
    steerRef.current = clamped;
    setUiSteer(clamped);
  };
  const resetSteer = () => {
    steerRef.current = 0;
    setUiSteer(0);
    if (!eStopLatched) {
      sendControlJson({
        type: "drive",
        deviceId: "CAR_001",
        steer: 0,
        throttle: Number(throttleRef.current.toFixed(2)),
        eStop: false,
      });
    }
  };

  // --- Multi-Touch Throttle Slider (Right) ---
  const handleThrottleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const norm = 1 - ((e.clientY - rect.top) / rect.height) * 2;
    const clamped = Math.max(-1, Math.min(1, norm));
    throttleRef.current = clamped;
    setUiThrottle(clamped);
  };
  const resetThrottle = () => {
    throttleRef.current = 0;
    setUiThrottle(0);
    if (!eStopLatched) {
      sendControlJson({
        type: "drive",
        deviceId: "CAR_001",
        steer: Number(steerRef.current.toFixed(2)),
        throttle: 0,
        eStop: false,
      });
    }
  };

  return (
    <main className="relative w-screen h-[100dvh] bg-zinc-950 overflow-hidden touch-none select-none">
      {/* Layer 1: Independent WebRTC Video Feed */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={() => videoRef.current?.play().catch(() => {})}
        className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
          camState === "LIVE" ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      />

      {/* Camera Standby / Offline Fallback Backdrop */}
      {camState !== "LIVE" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_center,#18181b_0%,#09090b_70%)] px-6 text-center">
          <div className="px-4 py-2 rounded-full border border-zinc-800 bg-zinc-900/80 text-xs font-mono tracking-wider text-zinc-300">
            {camState === "CONNECTING"
              ? "WEBRTC HANDSHAKING WITH CAMERA..."
              : "CAMERA OFFLINE — ESP32 DIRECT CONTROL ACTIVE"}
          </div>
          <p className="text-[11px] font-mono text-zinc-500 max-w-md">{camDetail}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                teardownPeer(true, "Retrying camera handshake...");
                sendWebRtcSignal({ type: "viewer-ready", deviceId: "CAR_001" });
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
            >
              Retry Camera
            </button>
            <a
              href="/camera"
              target="_blank"
              rel="noreferrer"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40"
            >
              Open Browser Camera (/camera)
            </a>
          </div>
        </div>
      )}

      {/* Layer 2: Top HUD Bar */}
      <header className="relative z-20 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-zinc-950/75 backdrop-blur-md border-b border-zinc-800/80">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold tracking-wider text-white font-mono">CAR_001</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-bold font-mono ${
              espOnline
                ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
                : wsConnected
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                : "bg-rose-500/20 text-rose-400 border border-rose-500/40"
            }`}
          >
            {espOnline ? "ESP32 ONLINE" : wsConnected ? "WS READY (WAIT ESP)" : "WS RECONNECTING"}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-bold font-mono ${
              camState === "LIVE"
                ? "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                : "bg-zinc-800 text-zinc-400 border border-zinc-700"
            }`}
          >
            CAM: {camState}
          </span>
          {telemetry.battV !== undefined && (
            <span className="text-[11px] font-mono text-zinc-300">
              {telemetry.battV.toFixed(2)}V ({telemetry.battPct ?? 0}%)
            </span>
          )}
          {telemetry.ssid && (
            <span className="hidden sm:inline text-[11px] font-mono text-zinc-400">
              {telemetry.ssid}
            </span>
          )}
          {telemetry.lat && telemetry.lng ? (
            <a
              href={`https://maps.google.com/?q=${telemetry.lat},${telemetry.lng}`}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-mono text-sky-400 underline"
            >
              GPS
            </a>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const next = !torchOn;
              setTorchOn(next);
              sendWebRtcSignal({ type: "cam-ctrl", torchOn: next });
            }}
            disabled={camState !== "LIVE"}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
              torchOn
                ? "bg-amber-400 text-zinc-950 border-amber-300"
                : "bg-zinc-900 text-zinc-300 border-zinc-700 disabled:opacity-40"
            }`}
          >
            Torch
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !frontCam;
              setFrontCam(next);
              sendWebRtcSignal({ type: "cam-ctrl", frontCamera: next });
            }}
            disabled={camState !== "LIVE"}
            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-zinc-900 text-zinc-300 border border-zinc-700 disabled:opacity-40"
          >
            Flip Cam
          </button>
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-zinc-900 text-zinc-300 border border-zinc-700"
          >
            Settings
          </button>
        </div>
      </header>

      {/* Optional Settings Modal */}
      {showSettings && (
        <div className="absolute top-14 right-3 z-30 w-80 max-w-[92vw] rounded-2xl bg-zinc-900/95 border border-zinc-700 p-4 shadow-2xl space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-zinc-200">
              Hardware & TURN Settings
            </span>
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="text-xs text-zinc-400 hover:text-white"
            >
              Close
            </button>
          </div>
          <div className="flex items-center justify-between rounded-xl bg-zinc-950 p-2.5 border border-zinc-800">
            <span className="text-xs text-zinc-300">
              Phone Charger Relay ({telemetry.chargeRelay ? "ON" : "OFF"})
            </span>
            <button
              type="button"
              onClick={() =>
                sendControlJson({
                  type: "config",
                  deviceId: "CAR_001",
                  chargeRelay: !telemetry.chargeRelay,
                })
              }
              className="px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-500 text-zinc-950"
            >
              Toggle
            </button>
          </div>
          <div className="space-y-1.5">
            <label className="block text-[11px] text-zinc-400">Custom TURN URL (optional)</label>
            <input
              value={turnUrl}
              onChange={(e) => {
                setTurnUrl(e.target.value);
                turnUrlRef.current = e.target.value;
                try {
                  localStorage.setItem("rc_turn_url", e.target.value);
                } catch {}
              }}
              placeholder="turn:your-turn-host:3478"
              className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-xs text-white"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                value={turnUser}
                onChange={(e) => {
                  setTurnUser(e.target.value);
                  turnUserRef.current = e.target.value;
                  try {
                    localStorage.setItem("rc_turn_user", e.target.value);
                  } catch {}
                }}
                placeholder="TURN user"
                className="rounded-lg bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-xs text-white"
              />
              <input
                value={turnPass}
                onChange={(e) => {
                  setTurnPass(e.target.value);
                  turnPassRef.current = e.target.value;
                  try {
                    localStorage.setItem("rc_turn_pass", e.target.value);
                  } catch {}
                }}
                placeholder="TURN pass"
                className="rounded-lg bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-xs text-white"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                teardownPeer(true, "Applying TURN & reconnecting...");
                sendWebRtcSignal({ type: "viewer-ready", deviceId: "CAR_001" });
              }}
              className="w-full py-1.5 rounded-lg text-xs font-bold bg-sky-500 text-zinc-950"
            >
              Apply & Reconnect Camera
            </button>
          </div>
          <a
            href="/camera"
            target="_blank"
            rel="noreferrer"
            className="block w-full text-center py-1.5 rounded-lg text-xs font-semibold bg-zinc-800 text-zinc-200 border border-zinc-700"
          >
            Open Browser Camera Node (/camera)
          </a>
        </div>
      )}

      {/* Layer 3: Bottom Multi-Touch Controls + Emergency STOP */}
      <div className="absolute inset-x-0 bottom-0 z-20 flex items-end justify-between px-4 pb-5 pt-2 pointer-events-none">
        {/* Left Steering Joystick */}
        <div className="pointer-events-auto flex flex-col items-center gap-1.5">
          <div
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleSteerMove(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons > 0 || e.pressure > 0) handleSteerMove(e);
            }}
            onPointerUp={resetSteer}
            onPointerCancel={resetSteer}
            className="relative w-40 h-24 rounded-full bg-zinc-900/75 border-2 border-zinc-700/80 backdrop-blur-sm flex items-center justify-center touch-none"
          >
            <div className="w-28 h-1 rounded-full bg-zinc-700/70" />
            <div
              style={{ transform: `translateX(${uiSteer * 52}px)` }}
              className="absolute w-12 h-12 rounded-full bg-emerald-400/90 border-2 border-white shadow-lg"
            />
          </div>
          <span className="text-[10px] font-mono text-zinc-400">
            STEER {uiSteer.toFixed(2)}
          </span>
        </div>

        {/* Center Emergency STOP / RESUME */}
        <div className="pointer-events-auto flex flex-col items-center gap-2 pb-1">
          {!eStopLatched ? (
            <button
              type="button"
              onClick={triggerEStop}
              className="w-24 h-24 rounded-full bg-rose-600 active:bg-rose-500 border-4 border-rose-300 shadow-[0_0_30px_rgba(225,29,72,0.65)] text-white font-black text-sm tracking-wider"
            >
              STOP
            </button>
          ) : (
            <button
              type="button"
              onClick={resumeDrive}
              className="w-24 h-24 rounded-full bg-emerald-500 active:bg-emerald-400 border-4 border-emerald-200 shadow-[0_0_25px_rgba(16,185,129,0.6)] text-zinc-950 font-black text-xs tracking-wider"
            >
              RESUME
            </button>
          )}
        </div>

        {/* Right Throttle Slider */}
        <div className="pointer-events-auto flex flex-col items-center gap-1.5">
          <div
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleThrottleMove(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons > 0 || e.pressure > 0) handleThrottleMove(e);
            }}
            onPointerUp={resetThrottle}
            onPointerCancel={resetThrottle}
            className="relative w-24 h-44 rounded-full bg-zinc-900/75 border-2 border-zinc-700/80 backdrop-blur-sm flex items-center justify-center touch-none"
          >
            <div className="w-1 h-32 rounded-full bg-zinc-700/70" />
            <div
              style={{ transform: `translateY(${-uiThrottle * 62}px)` }}
              className="absolute w-12 h-12 rounded-full bg-sky-400/90 border-2 border-white shadow-lg"
            />
          </div>
          <span className="text-[10px] font-mono text-zinc-400">
            THROTTLE {uiThrottle.toFixed(2)}
          </span>
        </div>
      </div>
    </main>
  );
}

