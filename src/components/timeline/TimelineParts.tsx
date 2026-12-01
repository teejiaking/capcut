import { Blend, Eye, EyeOff, Film, Layers, Music, Volume2, VolumeX } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { clipEnd } from '../../lib/timeline';
import { blurEditable, formatTime } from '../../lib/util';
import { toggleTrack, useEditor } from '../../store/editor';
import type { Asset, Clip, Track } from '../../types';
import { HEADER_W, LANE_PAD, rowHeight, timeToX } from './geometry';

// ---------- Track header ----------

export function TrackHead({ track, label }: { track: Track; label: string }) {
  const Icon = track.kind === 'main' ? Film : track.kind === 'overlay' ? Layers : Music;
  return (
    <div className="tl-head" style={{ height: rowHeight(track) }} onPointerDown={(e) => e.stopPropagation()}>
      <Icon size={13} />
      <span className="tl-name">{label}</span>
      {track.kind !== 'audio' && (
        <button
          className="icon-btn sm"
          title={track.hidden ? 'Show track' : 'Hide track'}
          aria-label={`${track.hidden ? 'Show' : 'Hide'} ${label}`}
          onClick={() => toggleTrack(track.id, 'hidden')}
        >
          {track.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      )}
      <button
        className="icon-btn sm"
        title={track.muted ? 'Unmute track' : 'Mute track'}
        aria-label={`${track.muted ? 'Unmute' : 'Mute'} ${label}`}
        onClick={() => toggleTrack(track.id, 'muted')}
      >
        {track.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
      </button>
    </div>
  );
}

// ---------- Clip ----------

interface ClipViewProps {
  clip: Clip;
  asset: Asset | undefined;
  pps: number;
  height: number;
  selected: boolean;
  ghost?: boolean;
  dimmed?: boolean;
  /** Override for the ghost position (timeline seconds). */
  left?: number;
}

export const ClipView = memo(function ClipView({ clip, asset, pps, height, selected, ghost, dimmed, left }: ClipViewProps) {
  const width = Math.max(4, clip.duration * pps);
  const x = timeToX(left ?? clip.start, pps);
  const name = clip.type === 'text' ? clip.text.split('\n')[0] || 'Text' : (asset?.name ?? 'Missing media');
  const speed = clip.type === 'video' || clip.type === 'audio' ? clip.speed : 1;
  const muted = (clip.type === 'video' && asset?.hasAudio && clip.volume === 0) || false;
  const hasTransition = (clip.type === 'video' || clip.type === 'image') && clip.transitionIn.type !== 'none';
  return (
    <div
      className={`clip ${clip.type}${selected ? ' selected' : ''}${ghost ? ' ghost' : ''}${dimmed ? ' dimmed' : ''}`}
      style={{ left: x, width, height }}
      data-clip-id={ghost ? undefined : clip.id}
      data-testid={ghost ? 'ghost-clip' : 'clip'}
      title={`${name} · ${formatTime(clip.duration)}`}
    >
      {(clip.type === 'video' || clip.type === 'image') && asset && <Filmstrip clip={clip} asset={asset} pps={pps} width={width} height={height} />}
      {clip.type === 'audio' && asset && <Waveform clip={clip} asset={asset} width={width} height={height} />}
      <div className="clip-label">
        {clip.type === 'audio' && <Music size={11} />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
        {Math.abs(speed - 1) > 1e-6 && <span className="badge">{Math.round(speed * 100) / 100}×</span>}
        {muted && <VolumeX size={11} />}
        {hasTransition && <Blend size={11} />}
      </div>
      {!ghost && (
        <>
          <div className="trim start" data-trim="start" aria-hidden="true" />
          <div className="trim end" data-trim="end" aria-hidden="true" />
        </>
      )}
    </div>
  );
});

function Filmstrip({ clip, asset, pps, width, height }: { clip: Clip; asset: Asset; pps: number; width: number; height: number }) {
  const thumbs = asset.thumbnails ?? [];
  if (thumbs.length === 0) return null;
  const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 16 / 9;
  let tileW = Math.max(24, height * aspect);
  let count = Math.ceil(width / tileW);
  if (count > 150) {
    count = 150;
    tileW = width / count;
  }
  const tiles: string[] = [];
  for (let i = 0; i < count; i++) {
    if (clip.type === 'video' && asset.duration > 0) {
      const src = clip.inPoint + (((i + 0.5) * tileW) / pps) * clip.speed;
      const idx = Math.min(thumbs.length - 1, Math.max(0, Math.floor((src / asset.duration) * thumbs.length)));
      tiles.push(thumbs[idx]);
    } else {
      tiles.push(thumbs[0]);
    }
  }
  return (
    <div className="clip-strip">
      {tiles.map((src, i) => (
        <img key={i} src={src} alt="" style={{ width: tileW }} draggable={false} />
      ))}
    </div>
  );
}

function Waveform({ clip, asset, width, height }: { clip: Clip; asset: Asset; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const peaks = asset.waveform;
  const rate = asset.waveformRate ?? 100;
  const inPoint = clip.type === 'audio' ? clip.inPoint : 0;
  const speed = clip.type === 'audio' ? clip.speed : 1;
  const span = clip.duration * speed;
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c || !peaks) return;
    const w = Math.max(1, Math.min(4096, Math.round(width)));
    const h = Math.max(1, height - 18);
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(190, 255, 230, 0.75)';
    const mid = h / 2;
    for (let x = 0; x < w; x++) {
      const s0 = (inPoint + (x / w) * span) * rate;
      const s1 = (inPoint + ((x + 1) / w) * span) * rate;
      let m = 0;
      for (let i = Math.floor(s0); i <= Math.min(peaks.length - 1, Math.ceil(s1)); i++) if (peaks[i] > m) m = peaks[i];
      const bar = Math.max(1, m * (h - 2));
      ctx.fillRect(x, mid - bar / 2, 1, bar);
    }
  }, [peaks, rate, inPoint, span, width, height]);
  if (!peaks) return null;
  return <canvas ref={ref} className="clip-wave" />;
}

// ---------- Transition markers (main track) ----------

export function TransitionMarkers({
  clips,
  pps,
  selectedId,
  onOpen,
}: {
  clips: Clip[];
  pps: number;
  selectedId: string | null;
  onOpen: (clipId: string) => void;
}) {
  const out = [];
  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1];
    const c = clips[i];
    const overlapEnd = clipEnd(prev);
    const mid = (c.start + overlapEnd) / 2;
    const on = (c.type === 'video' || c.type === 'image') && c.transitionIn.type !== 'none';
    if (on && overlapEnd > c.start) {
      out.push(
        <div
          key={`span-${c.id}`}
          className="transition-span"
          style={{ left: timeToX(c.start, pps), width: Math.max(1, (overlapEnd - c.start) * pps) }}
        />,
      );
    }
    out.push(
      <button
        key={`btn-${c.id}`}
        className={`transition-btn${on ? ' on' : ''}`}
        style={{ left: timeToX(mid, pps), outline: selectedId === c.id && on ? '1px solid var(--accent)' : undefined }}
        title={on ? 'Edit transition' : 'Add transition'}
        aria-label={on ? 'Edit transition' : 'Add transition'}
        data-testid="transition-btn"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onOpen(c.id)}
      >
        <Blend size={11} />
      </button>,
    );
  }
  return <>{out}</>;
}

// ---------- Ruler ----------

const INTERVALS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];

export function Ruler({
  pps,
  scrollLeft,
  width,
  onScrub,
}: {
  pps: number;
  scrollLeft: number;
  width: number;
  onScrub: (clientX: number, phase: 'start' | 'move' | 'end') => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const t = useEditor((s) => s.currentTime);
  useEffect(() => {
    const c = ref.current;
    if (!c || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const h = 28;
    c.width = Math.round(width * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = `${width}px`;
    c.style.height = `${h}px`;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);
    const major = INTERVALS.find((i) => i * pps >= 80) ?? 3600;
    const sub = major * pps >= 160 ? 10 : 5;
    const minor = major / sub;
    const t0 = Math.max(0, (scrollLeft - LANE_PAD) / pps);
    const t1 = (scrollLeft + width) / pps;
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'top';
    for (let i = Math.floor(t0 / minor); i * minor <= t1 + minor; i++) {
      const tt = i * minor;
      const x = Math.round(timeToX(tt, pps) - scrollLeft) + 0.5;
      const isMajor = i % sub === 0;
      ctx.fillStyle = isMajor ? '#7d808a' : '#43464f';
      ctx.fillRect(x, isMajor ? 14 : 20, 1, isMajor ? 14 : 8);
      if (isMajor) {
        ctx.fillStyle = '#8f929c';
        ctx.fillText(formatTime(tt, major < 1), x + 4, 3);
      }
    }
  }, [pps, scrollLeft, width]);

  return (
    <div
      className="tl-ruler"
      data-testid="ruler"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        blurEditable();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        onScrub(e.clientX, 'start');
      }}
      onPointerMove={(e) => {
        if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) onScrub(e.clientX, 'move');
      }}
      onPointerUp={(e) => {
        if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
          (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
          onScrub(e.clientX, 'end');
        }
      }}
    >
      <canvas ref={ref} />
      <div className="tl-ruler-head" style={{ left: timeToX(t, pps) - scrollLeft }} />
    </div>
  );
}

export function Playhead({ pps }: { pps: number }) {
  const t = useEditor((s) => s.currentTime);
  return <div className="playhead" data-testid="playhead" style={{ left: HEADER_W + timeToX(t, pps) }} />;
}
