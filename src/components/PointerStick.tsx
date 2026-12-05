"use client";

import React, { useRef, useState } from "react";

interface PointerStickProps {
  label: string;
  sublabel?: string;
  onMove: (x: number, y: number) => void;
}

export function PointerStick({ label, sublabel, onMove }: PointerStickProps) {
  const padRef = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const draggingRef = useRef(false);

  const updateFromClient = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxR = rect.width * 0.36;
    const dx = Math.max(-maxR, Math.min(maxR, clientX - cx));
    const dy = Math.max(-maxR, Math.min(maxR, clientY - cy));
    setKnob({ x: dx, y: dy });
    onMove(Number((dx / maxR).toFixed(2)), Number((-dy / maxR).toFixed(2)));
  };

  const reset = () => {
    draggingRef.current = false;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };

  return (
    <div className="flex flex-col items-center gap-2 select-none">
      <div
        ref={padRef}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerUp={reset}
        onPointerCancel={reset}
        className="relative w-36 h-36 rounded-full bg-zinc-900/90 border border-zinc-800 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
      >
        <div className="w-20 h-20 rounded-full border border-zinc-800/70 pointer-events-none" />
        <div
          style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }}
          className="absolute w-12 h-12 rounded-full bg-emerald-500 border-2 border-emerald-300 shadow-lg pointer-events-none transition-transform duration-75"
        />
      </div>
      <div className="text-center">
        <div className="text-xs font-mono font-semibold text-zinc-200">{label}</div>
        {sublabel && <div className="text-[11px] font-mono text-zinc-500">{sublabel}</div>}
      </div>
    </div>
  );
}
