"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_ICE: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

export default function CameraPublisherPage() {
  const [status, setStatus] = useState("INITIALIZING CAMERA...");
  const [streaming, setStreaming] = useState(false);
  const [frontCamera, setFrontCamera] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE);
  const currentSidRef = useRef("");
  const lastOfferMsRef = useRef(0);
  const afterSignalIdRef = useRef(0);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const pollingBusyRef = useRef(false);

  const sendSignal = useCallback(async (payload: Record<string, unknown>) => {
    try {
      await fetch("/api/webrtc/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: "CAR_001",
          target: "viewer",
          payload,
        }),
      });
    } catch {
      // ignore transient network errors
    }
  }, []);

  const startLocalCamera = useCallback(async (useFront: boolean) => {
    setErrorMsg(null);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: useFront ? "user" : { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
      // Replace track in active peer connection if connected
      const videoTrack = stream.getVideoTracks()[0];
      if (pcRef.current && videoTrack) {
        const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
        if (sender) {
          await sender.replaceTrack(videoTrack).catch(() => {});
        }
      }
      setStreaming(true);
      setStatus("CAMERA READY — WAITING FOR VIEWER");
    } catch (err) {
      setStreaming(false);
      setErrorMsg(err instanceof Error ? err.message : "Camera permission denied or unavailable");
      setStatus("CAMERA ERROR");
    }
  }, []);

  const applyTorch = useCallback(async (enable: boolean) => {
    setTorchOn(enable);
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({
        advanced: [{ torch: enable } as MediaTrackConstraintSet],
      });
    } catch {
      // Torch not supported on this browser/device
    }
  }, []);

  const createAndSendOffer = useCallback(
    async (sid: string) => {
      const stream = streamRef.current;
      if (!stream) return;
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      pendingIceRef.current = [];

      const servers = [...iceServersRef.current];
      try {
        const customUrl = localStorage.getItem("rc_turn_url")?.trim();
        if (customUrl) {
          servers.push({
            urls: customUrl,
            username: localStorage.getItem("rc_turn_user")?.trim() || undefined,
            credential: localStorage.getItem("rc_turn_pass")?.trim() || undefined,
          });
        }
      } catch {
        // ignore storage errors
      }

      const pc = new RTCPeerConnection({ iceServers: servers });
      pcRef.current = pc;

      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          sendSignal({
            type: "candidate",
            sid,
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid,
            sdpMLineIndex: ev.candidate.sdpMLineIndex,
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc !== pcRef.current) return;
        if (pc.connectionState === "connected") {
          setStatus("STREAMING LIVE TO VIEWER");
        } else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          setStatus("VIEWER DISCONNECTED — WAITING");
        } else if (pc.connectionState === "connecting") {
          setStatus("WEBRTC CONNECTING...");
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal({ type: "offer", sid, sdp: offer.sdp });
      setStatus("OFFER SENT — HANDSHAKING...");
    },
    [sendSignal]
  );

  useEffect(() => {
    startLocalCamera(frontCamera);
  }, [frontCamera, startLocalCamera]);

  useEffect(() => {
    let closed = false;

    const readyTimer = setInterval(() => {
      if (closed || !streamRef.current) return;
      if (pcRef.current?.connectionState !== "connected") {
        sendSignal({ type: "camera-ready", deviceId: "CAR_001" });
      }
    }, 4000);

    const pollTimer = setInterval(async () => {
      if (closed || pollingBusyRef.current) return;
      pollingBusyRef.current = true;
      try {
        const res = await fetch(
          `/api/webrtc/signal?deviceId=CAR_001&target=camera&afterId=${afterSignalIdRef.current}`,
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
            afterSignalIdRef.current = Math.max(afterSignalIdRef.current, Number(s.id));
            const msg = s.payload;
            const type = msg.type as string | undefined;
            if (type === "viewer-ready") {
              const sid = (msg.sid as string) || "";
              const now = Date.now();
              const state = pcRef.current?.connectionState;
              const healthy =
                state === "connected" ||
                ((state === "connecting" || state === "new") && now - lastOfferMsRef.current < 20000);
              if (sid !== currentSidRef.current || !healthy) {
                if (now - lastOfferMsRef.current > 1500) {
                  currentSidRef.current = sid;
                  lastOfferMsRef.current = now;
                  await createAndSendOffer(sid);
                }
              }
            } else if (type === "answer" && typeof msg.sdp === "string") {
              const sid = (msg.sid as string) || "";
              if (sid && sid !== currentSidRef.current) continue;
              const pc = pcRef.current;
              if (pc && pc.signalingState !== "stable") {
                await pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
                for (const c of pendingIceRef.current) {
                  await pc.addIceCandidate(c).catch(() => {});
                }
                pendingIceRef.current = [];
              }
            } else if (type === "candidate" && typeof msg.candidate === "string") {
              const sid = (msg.sid as string) || "";
              if (sid && sid !== currentSidRef.current) continue;
              const cand: RTCIceCandidateInit = {
                candidate: msg.candidate,
                sdpMid: (msg.sdpMid as string) ?? "0",
                sdpMLineIndex: (msg.sdpMLineIndex as number) ?? 0,
              };
              const pc = pcRef.current;
              if (pc && pc.remoteDescription) {
                await pc.addIceCandidate(cand).catch(() => {});
              } else {
                pendingIceRef.current.push(cand);
              }
            } else if (type === "cam-ctrl") {
              if (typeof msg.torchOn === "boolean") applyTorch(msg.torchOn);
              if (typeof msg.frontCamera === "boolean") setFrontCamera(msg.frontCamera);
            }
          }
        }
      } catch {
        // ignore transient poll errors
      } finally {
        pollingBusyRef.current = false;
      }
    }, 700);

    return () => {
      closed = true;
      clearInterval(readyTimer);
      clearInterval(pollTimer);
      sendSignal({ type: "camera-offline", deviceId: "CAR_001" });
      pcRef.current?.close();
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [applyTorch, createAndSendOffer, sendSignal]);

  return (
    <main className="relative w-screen h-[100dvh] bg-zinc-950 overflow-hidden flex flex-col">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="absolute inset-0 w-full h-full object-cover"
      />
      <header className="relative z-10 flex items-center justify-between gap-2 px-4 py-3 bg-zinc-950/75 backdrop-blur-md border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold font-mono text-white">CAR_001 CAMERA NODE</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-bold ${
              streaming
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                : "bg-rose-500/20 text-rose-300 border border-rose-500/40"
            }`}
          >
            {status}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => applyTorch(!torchOn)}
            className={`px-3 py-1 rounded-lg text-xs font-semibold border ${
              torchOn
                ? "bg-amber-400 text-zinc-950 border-amber-300"
                : "bg-zinc-900 text-zinc-200 border-zinc-700"
            }`}
          >
            Torch
          </button>
          <button
            type="button"
            onClick={() => setFrontCamera((v) => !v)}
            className="px-3 py-1 rounded-lg text-xs font-semibold bg-zinc-900 text-zinc-200 border border-zinc-700"
          >
            Flip Cam
          </button>
          <a
            href="/"
            className="px-3 py-1 rounded-lg text-xs font-semibold bg-zinc-800 text-zinc-200 border border-zinc-700"
          >
            Controller
          </a>
        </div>
      </header>
      {errorMsg && (
        <div className="relative z-10 m-auto max-w-sm rounded-xl bg-zinc-900/90 border border-rose-500/40 p-4 text-center space-y-2">
          <p className="text-xs font-mono text-rose-300">{errorMsg}</p>
          <button
            type="button"
            onClick={() => startLocalCamera(frontCamera)}
            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-600 text-white"
          >
            Retry Camera Permission
          </button>
        </div>
      )}
    </main>
  );
}
