import { Maximize2, Pause, Play, SkipBack, SkipForward, StepBack, StepForward } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type RefObject } from 'react';
import { ASPECT_ORDER, ASPECT_RATIOS, refSize } from '../constants';
import { engine } from '../lib/playback';
import { activeClipsOnTrack, projectDuration, visualTracksBottomUp } from '../lib/timeline';
import { blurEditable, clamp, formatTime } from '../lib/util';
import { boxContains, clipBox } from '../render/layout';
import { beginGesture, endGesture, select, updateGesture, updateSettings, useEditor } from '../store/editor';
import type { AspectRatio, VisualClip } from '../types';
import { isVisualClip } from '../types';

export function Preview() {
  const aspect = useEditor((s) => s.project.settings.aspect);
  const empty = useEditor((s) => Object.keys(s.project.clips).length === 0);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const { w: RW, h: RH } = refSize(aspect);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      const pad = document.fullscreenElement === stage ? 0 : 24;
      const aw = Math.max(0, stage.clientWidth - pad * 2);
      const ah = Math.max(0, stage.clientHeight - pad * 2);
      const k = Math.min(aw / RW, ah / RH);
      setSize({ w: Math.floor(RW * k), h: Math.floor(RH * k) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(stage);
    document.addEventListener('fullscreenchange', update);
    return () => {
      ro.disconnect();
      document.removeEventListener('fullscreenchange', update);
    };
  }, [RW, RH]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || size.w === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const k = Math.min(1, (size.w * dpr) / RW);
    c.width = Math.max(2, Math.round(RW * k));
    c.height = Math.max(2, Math.round(RH * k));
    engine.invalidate();
  }, [size, RW, RH]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    engine.attach(c);
    return () => engine.detach(c);
  }, []);

  return (
    <section className="preview" aria-label="Preview">
      <div className="stage" ref={stageRef}>
        <div className="stage-inner" style={{ width: size.w, height: size.h }}>
          <canvas ref={canvasRef} data-testid="preview-canvas" />
          <PreviewOverlay cssW={size.w} />
        </div>
        {empty && <div className="stage-empty">Import media and add it to the timeline to start editing</div>}
      </div>
      <Transport stage={stageRef} />
    </section>
  );
}

function Transport({ stage }: { stage: RefObject<HTMLDivElement | null> }) {
  const playing = useEditor((s) => s.playing);
  const t = useEditor((s) => s.currentTime);
  const duration = useEditor((s) => projectDuration(s.project));
  const fps = useEditor((s) => s.project.settings.fps);
  const aspect = useEditor((s) => s.project.settings.aspect);
  const step = (frames: number) => engine.seek(clamp(Math.round((t + frames / fps) * fps) / fps, 0, duration));
  return (
    <div className="transport">
      <div className="timecode" data-testid="timecode">
        <b>{formatTime(t)}</b> / {formatTime(duration)}
      </div>
      <div className="transport-mid">
        <button className="icon-btn" title="Go to start (Home)" aria-label="Go to start" onClick={() => engine.seek(0)}>
          <SkipBack size={16} />
        </button>
        <button className="icon-btn" title="Previous frame (←)" aria-label="Previous frame" onClick={() => step(-1)}>
          <StepBack size={16} />
        </button>
        <button
          className="play-btn"
          title={playing ? 'Pause (Space)' : 'Play (Space)'}
          aria-label={playing ? 'Pause' : 'Play'}
          disabled={duration <= 0}
          onClick={() => engine.toggle()}
        >
          {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>
        <button className="icon-btn" title="Next frame (→)" aria-label="Next frame" onClick={() => step(1)}>
          <StepForward size={16} />
        </button>
        <button className="icon-btn" title="Go to end (End)" aria-label="Go to end" onClick={() => engine.seek(duration)}>
          <SkipForward size={16} />
        </button>
      </div>
      <div className="transport-right">
        <select
          className="select"
          aria-label="Canvas ratio"
          value={aspect}
          onChange={(e) => {
            const v = e.target.value as AspectRatio;
            updateSettings((p) => {
              p.settings.aspect = v;
            });
          }}
        >
          {ASPECT_ORDER.map((a) => (
            <option key={a} value={a}>
              {a} · {ASPECT_RATIOS[a].label.split(' · ')[0]}
            </option>
          ))}
        </select>
        <button
          className="icon-btn"
          title="Full screen preview"
          aria-label="Full screen preview"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void stage.current?.requestFullscreen?.();
          }}
        >
          <Maximize2 size={16} />
        </button>
      </div>
    </div>
  );
}

type Drag =
  | { kind: 'move'; id: string; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'scale'; id: string; cx: number; cy: number; d0: number; s0: number }
  | { kind: 'rotate'; id: string; cx: number; cy: number; a0: number; r0: number };

function PreviewOverlay({ cssW }: { cssW: number }) {
  const project = useEditor((s) => s.project);
  const assets = useEditor((s) => s.assets);
  const t = useEditor((s) => s.currentTime);
  const selectedId = useEditor((s) => s.selectedClipId);
  const playing = useEditor((s) => s.playing);
  const [, setFontTick] = useState(0);
  const [guides, setGuides] = useState({ v: false, h: false });
  const drag = useRef<Drag | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const { w: RW, h: RH } = refSize(project.settings.aspect);
  const k = cssW > 0 ? cssW / RW : 1;

  useEffect(() => {
    const onFonts = () => setFontTick((n) => n + 1);
    document.fonts?.addEventListener('loadingdone', onFonts);
    return () => document.fonts?.removeEventListener('loadingdone', onFonts);
  }, []);

  const selected = selectedId ? project.clips[selectedId] : undefined;
  const track = selected ? project.tracks.find((tr) => tr.id === selected.trackId) : undefined;
  const visible =
    selected && isVisualClip(selected) && track && !track.hidden && t >= selected.start - 1e-6 && t < selected.start + selected.duration - 1e-6;
  const box = visible ? clipBox(selected, selected.type === 'text' ? undefined : assets[selected.assetId], RW, RH) : null;

  const toRef = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  };

  const hitTest = (x: number, y: number): VisualClip | null => {
    const tracks = visualTracksBottomUp(project).filter((tr) => !tr.hidden).reverse();
    for (const tr of tracks) {
      const clips = activeClipsOnTrack(project, tr.id, t).reverse() as VisualClip[];
      for (const c of clips) {
        const b = clipBox(c, c.type === 'text' ? undefined : assets[c.assetId], RW, RH);
        if (boxContains(b, x, y)) return c;
      }
    }
    return null;
  };

  const startMove = (e: RPointerEvent, clip: VisualClip) => {
    const p = toRef(e);
    drag.current = { kind: 'move', id: clip.id, sx: p.x, sy: p.y, ox: clip.transform.x, oy: clip.transform.y };
    beginGesture();
    ref.current?.setPointerCapture(e.pointerId);
  };

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || playing) return;
    blurEditable();
    const target = e.target as HTMLElement;
    const handle = target.dataset.handle;
    if (handle && box && selected && isVisualClip(selected)) {
      e.stopPropagation();
      const p = toRef(e);
      beginGesture();
      ref.current?.setPointerCapture(e.pointerId);
      if (handle === 'rotate') {
        drag.current = {
          kind: 'rotate',
          id: selected.id,
          cx: box.cx,
          cy: box.cy,
          a0: Math.atan2(p.y - box.cy, p.x - box.cx),
          r0: selected.transform.rotation,
        };
      } else {
        drag.current = {
          kind: 'scale',
          id: selected.id,
          cx: box.cx,
          cy: box.cy,
          d0: Math.max(1, Math.hypot(p.x - box.cx, p.y - box.cy)),
          s0: selected.transform.scale,
        };
      }
      return;
    }
    const p = toRef(e);
    if (box && selected && isVisualClip(selected) && boxContains(box, p.x, p.y)) {
      startMove(e, selected);
      return;
    }
    const hit = hitTest(p.x, p.y);
    select(hit ? hit.id : null);
    if (hit) startMove(e, hit);
  };

  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = toRef(e);
    if (d.kind === 'move') {
      let nx = d.ox + (p.x - d.sx) / RW;
      let ny = d.oy + (p.y - d.sy) / RH;
      const snap = 6 / k;
      const v = Math.abs(nx * RW) < snap;
      const h = Math.abs(ny * RH) < snap;
      if (v) nx = 0;
      if (h) ny = 0;
      setGuides({ v, h });
      updateGesture((pr) => {
        const c = pr.clips[d.id];
        if (c && c.type !== 'audio') {
          c.transform.x = clamp(nx, -1.5, 1.5);
          c.transform.y = clamp(ny, -1.5, 1.5);
        }
      });
    } else if (d.kind === 'scale') {
      const dist = Math.hypot(p.x - d.cx, p.y - d.cy);
      const s = clamp((d.s0 * dist) / d.d0, 0.05, 10);
      updateGesture((pr) => {
        const c = pr.clips[d.id];
        if (c && c.type !== 'audio') c.transform.scale = Math.round(s * 1000) / 1000;
      });
    } else {
      const a = Math.atan2(p.y - d.cy, p.x - d.cx);
      let r = d.r0 + ((a - d.a0) * 180) / Math.PI;
      r = ((((r + 180) % 360) + 360) % 360) - 180;
      for (const snapTo of [-180, -90, 0, 90, 180]) if (Math.abs(r - snapTo) < 3) r = snapTo;
      if (r === -180) r = 180;
      updateGesture((pr) => {
        const c = pr.clips[d.id];
        if (c && c.type !== 'audio') c.transform.rotation = Math.round(r * 10) / 10;
      });
    }
  };

  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setGuides({ v: false, h: false });
    endGesture();
    if (ref.current?.hasPointerCapture(e.pointerId)) ref.current.releasePointerCapture(e.pointerId);
  };

  const bw = box ? box.w * box.scale * k : 0;
  const bh = box ? box.h * box.scale * k : 0;

  return (
    <div
      ref={ref}
      className="overlay"
      data-testid="preview-overlay"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => {
        if (selected?.type === 'text') document.getElementById('text-content')?.focus();
      }}
    >
      {box && !playing && (
        <div
          className="sel-box"
          data-testid="selection-box"
          style={{
            left: box.cx * k - bw / 2,
            top: box.cy * k - bh / 2,
            width: bw,
            height: bh,
            transform: `rotate(${box.rotation}deg)`,
          }}
        >
          {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
            <span
              key={corner}
              data-handle={corner}
              className="sel-handle scale"
              style={{ left: corner.includes('w') ? 0 : '100%', top: corner.includes('n') ? 0 : '100%' }}
            />
          ))}
          <span data-handle="rotate" className="sel-handle rotate" />
        </div>
      )}
      {guides.v && <div className="guide v" />}
      {guides.h && <div className="guide h" />}
    </div>
  );
}
