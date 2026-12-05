import React, { useEffect, useRef } from 'react';

interface VoiceVisualizerProps {
  mode: 'idle' | 'listening' | 'thinking' | 'speaking';
  audioLevelRef: React.MutableRefObject<number>;
}

export const VoiceVisualizer: React.FC<VoiceVisualizerProps> = ({ mode, audioLevelRef }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef(mode);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    let phase = 0;

    const drawFrame = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = 208;
      const height = 208;
      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2;
      const currentMode = modeRef.current;
      const liveLevel = Math.min(1, Math.max(0, audioLevelRef.current));

      const speed = currentMode === 'thinking' ? 0.045 : currentMode === 'listening' ? 0.032 : currentMode === 'speaking' ? 0.036 : 0.012;
      if (!prefersReduced) {
        phase += speed;
      }

      // Outer precision hairline ring
      ctx.beginPath();
      ctx.arc(cx, cy, 86, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.7)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Calibrated tick marks (24 ticks around dial)
      for (let i = 0; i < 24; i += 1) {
        const angle = (i / 24) * Math.PI * 2 + phase * 0.15;
        const innerR = i % 6 === 0 ? 78 : 82;
        const outerR = 86;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * innerR, cy + Math.sin(angle) * innerR);
        ctx.lineTo(cx + Math.cos(angle) * outerR, cy + Math.sin(angle) * outerR);
        ctx.strokeStyle = i % 6 === 0 ? 'rgba(56, 189, 248, 0.55)' : 'rgba(100, 116, 139, 0.35)';
        ctx.lineWidth = i % 6 === 0 ? 1.5 : 1;
        ctx.stroke();
      }

      // Reactive harmonic acoustic ring
      const baseRadius = 56;
      const amplitude =
        currentMode === 'listening'
          ? 7 + liveLevel * 20
          : currentMode === 'speaking'
            ? 8 + Math.abs(Math.sin(phase * 2.2)) * 10
            : currentMode === 'thinking'
              ? 6
              : 2.2;

      const strokeColor =
        currentMode === 'listening'
          ? '#38BDF8'
          : currentMode === 'thinking'
            ? '#F59E0B'
            : currentMode === 'speaking'
              ? '#10B981'
              : '#64748B';

      ctx.beginPath();
      const samples = 96;
      for (let i = 0; i <= samples; i += 1) {
        const theta = (i / samples) * Math.PI * 2;
        const harmonic =
          Math.sin(theta * 3 + phase * 2) * 0.55 +
          Math.cos(theta * 5 - phase * 1.6) * 0.45;
        const r = baseRadius + harmonic * amplitude;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Secondary inner ring
      ctx.beginPath();
      ctx.arc(cx, cy, 38 + (currentMode === 'listening' ? liveLevel * 6 : 0), 0, Math.PI * 2);
      ctx.strokeStyle =
        currentMode === 'idle' ? 'rgba(100, 116, 139, 0.35)' : 'rgba(56, 189, 248, 0.35)';
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Core acoustic center
      ctx.beginPath();
      ctx.arc(cx, cy, 12 + (currentMode === 'listening' ? liveLevel * 4 : 0), 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();

      ctx.restore();

      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [audioLevelRef]);

  return (
    <div className="relative flex flex-col items-center justify-center">
      <canvas
        ref={canvasRef}
        data-testid="jarvis-voice-canvas"
        data-mode={mode}
        width={208}
        height={208}
        className="h-[192px] w-[192px] sm:h-[208px] sm:w-[208px]"
      />
    </div>
  );
};
