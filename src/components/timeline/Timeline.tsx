import { Copy, Expand, Magnet, Scissors, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as RPointerEvent } from 'react';
import { DEFAULT_IMAGE_DURATION, MAX_PX_PER_SEC, MIN_PX_PER_SEC } from '../../constants';
import { libraryDrag } from '../../lib/dragState';
import { engine } from '../../lib/playback';
import {
  clipEnd,
  clipsOnTrack,
  isRangeFree,
  mainInsertIndex,
  mainInsertTime,
  nearestFreeStart,
  projectDuration,
  trackAccepts,
  trimClip,
  type DropTarget,
} from '../../lib/timeline';
import { blurEditable, clamp, formatTime } from '../../lib/util';
import {
  addAssetToTimeline,
  beginGesture,
  clipFromAsset,
  deleteSelected,
  duplicateSelected,
  endGesture,
  moveClip,
  select,
  setLeftTab,
  setPxPerSec,
  setSnapping,
  splitableClipAt,
  splitAtPlayhead,
  updateGesture,
  useEditor,
} from '../../store/editor';
import type { Clip, Project } from '../../types';
import { HEADER_W, LANE_PAD, ZONE_H, rowHeight, timeToX } from './geometry';
import { ClipView, Playhead, Ruler, TrackHead, TransitionMarkers } from './TimelineParts';

/** What the pointer is over: a track row, a "new track" zone, or empty space under the tracks. */
type RowRef = { trackId?: string; zone?: 'top' | 'bottom'; empty?: boolean } | null;

interface Placement {
  target: DropTarget;
  row: string;
  start: number;
  insertTime?: number;
}

interface Visual {
  ghost: { clip: Clip; row: string; start: number } | null;
  insertTime: number | null;
  insertRow: string | null;
  snap: number | null;
  targetRow: string | null;
  /** Clip being moved (drawn dimmed in place). */
  dragging: string | null;
}

const NO_VISUAL: Visual = { ghost: null, insertTime: null, insertRow: null, snap: null, targetRow: null, dragging: null };

type Drag =
  | { kind: 'move'; clipId: string; x0: number; y0: number; grab: number; started: boolean; placement: Placement | null; snaps: number[] }
  | { kind: 'trim'; clipId: string; edge: 'start' | 'end'; x0: number; orig: Clip; onMain: boolean; snaps: number[] }
  | { kind: 'scrub' };

const zoomToSlider = (pps: number) => (Math.log(pps / MIN_PX_PER_SEC) / Math.log(MAX_PX_PER_SEC / MIN_PX_PER_SEC)) * 100;
const sliderToZoom = (v: number) => MIN_PX_PER_SEC * Math.pow(MAX_PX_PER_SEC / MIN_PX_PER_SEC, v / 100);

function snapPoints(p: Project, excludeId: string | null, t: number): number[] {
  const pts = new Set<number>([0, t]);
  for (const c of Object.values(p.clips)) {
    if (c.id === excludeId) continue;
    pts.add(c.start);
    pts.add(clipEnd(c));
  }
  return [...pts];
}

function nearestSnap(points: number[], candidates: number[], threshold: number): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null;
  for (const c of candidates) {
    for (const p of points) {
      const d = p - c;
      if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: p };
    }
  }
  return best;
}

function placementFor(p: Project, type: Clip['type'], duration: number, excludeId: string | undefined, pointerT: number, start: number, row: RowRef): Placement | null {
  if (!row) return null;
  const desired = Math.max(0, start);
  const freeTrack = (): Placement => {
    const kind = type === 'audio' ? 'audio' : 'overlay';
    const tracks = p.tracks.filter((t) => t.kind === kind);
    const ordered = kind === 'overlay' ? [...tracks].reverse() : tracks;
    for (const t of ordered) {
      if (isRangeFree(p, t.id, desired, duration, excludeId)) return { target: { kind: 'track', trackId: t.id, start: desired }, row: t.id, start: desired };
    }
    return { target: { kind: 'new-track', trackKind: kind, start: desired }, row: kind === 'overlay' ? 'zone:top' : 'zone:bottom', start: desired };
  };
  const mainInsert = (): Placement => {
    const main = p.tracks.find((t) => t.kind === 'main')!;
    const index = mainInsertIndex(p, pointerT, excludeId);
    const at = mainInsertTime(p, index, excludeId);
    return { target: { kind: 'main', index }, row: main.id, start: at, insertTime: at };
  };
  if (row.empty) return type === 'video' || type === 'image' ? mainInsert() : freeTrack();
  if (row.zone === 'top') {
    if (type === 'audio') return freeTrack();
    return { target: { kind: 'new-track', trackKind: 'overlay', start: desired }, row: 'zone:top', start: desired };
  }
  if (row.zone === 'bottom') {
    if (type === 'audio') return { target: { kind: 'new-track', trackKind: 'audio', start: desired }, row: 'zone:bottom', start: desired };
    return type === 'text' ? freeTrack() : mainInsert();
  }
  const track = p.tracks.find((t) => t.id === row.trackId);
  if (!track) return null;
  if (track.kind === 'main') return type === 'video' || type === 'image' ? mainInsert() : freeTrack();
  if (!trackAccepts(track.kind, { type })) return freeTrack();
  const s = nearestFreeStart(p, track.id, desired, duration, excludeId);
  return { target: { kind: 'track', trackId: track.id, start: desired }, row: track.id, start: s };
}

function rowAt(clientX: number, clientY: number): RowRef {
  const els = document.elementsFromPoint(clientX, clientY);
  for (const el of els) {
    const row = (el as HTMLElement).closest?.('[data-row]') as HTMLElement | null;
    if (row?.dataset.row) {
      const v = row.dataset.row;
      return v.startsWith('zone:') ? { zone: v.slice(5) as 'top' | 'bottom' } : { trackId: v };
    }
  }
  // Empty space below the last track still counts as the timeline.
  if (els.some((el) => (el as HTMLElement).classList?.contains('tl-content'))) return { empty: true };
  return null;
}

export function Timeline() {
  const project = useEditor((s) => s.project);
  const assets = useEditor((s) => s.assets);
  const pps = useEditor((s) => s.pxPerSec);
  const selectedId = useEditor((s) => s.selectedClipId);
  const snapping = useEditor((s) => s.snapping);
  const currentTime = useEditor((s) => s.currentTime);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewW, setViewW] = useState(800);
  const [visual, setVisual] = useState<Visual>(NO_VISUAL);
  const drag = useRef<Drag | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const autoScrollRaf = useRef(0);

  const duration = projectDuration(project);
  const laneWidth = Math.max(viewW - HEADER_W, LANE_PAD + (duration + 30) * pps);
  const canSplit = !!splitableClipAt(currentTime);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const timeAt = useCallback((clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return (clientX - r.left + el.scrollLeft - HEADER_W - LANE_PAD) / useEditor.getState().pxPerSec;
  }, []);

  // Ctrl/⌘ + wheel zooms around the pointer.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const old = useEditor.getState().pxPerSec;
      const next = clamp(old * Math.exp(-e.deltaY * 0.002), MIN_PX_PER_SEC, MAX_PX_PER_SEC);
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left - HEADER_W;
      const t = (px + el.scrollLeft - LANE_PAD) / old;
      setPxPerSec(next);
      requestAnimationFrame(() => {
        el.scrollLeft = Math.max(0, t * next + LANE_PAD - px);
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Keep the playhead in view while playing.
  useEffect(() => {
    return useEditor.subscribe((s, prev) => {
      if (!s.playing || s.currentTime === prev.currentTime) return;
      const el = scrollRef.current;
      if (!el) return;
      const x = timeToX(s.currentTime, s.pxPerSec);
      const visible = el.clientWidth - HEADER_W;
      if (x > el.scrollLeft + visible - 30 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - visible * 0.15);
    });
  }, []);

  const zoomTo = (next: number) => {
    const el = scrollRef.current;
    const old = useEditor.getState().pxPerSec;
    const v = clamp(next, MIN_PX_PER_SEC, MAX_PX_PER_SEC);
    setPxPerSec(v);
    if (el) {
      // Keep the playhead where it is on screen.
      const t = useEditor.getState().currentTime;
      const screenX = timeToX(t, old) - el.scrollLeft;
      requestAnimationFrame(() => {
        el.scrollLeft = Math.max(0, timeToX(t, v) - screenX);
      });
    }
  };

  const fit = () => {
    const el = scrollRef.current;
    const w = (el?.clientWidth ?? 800) - HEADER_W - LANE_PAD - 40;
    setPxPerSec(clamp(w / Math.max(1, duration), MIN_PX_PER_SEC, MAX_PX_PER_SEC));
    if (el) el.scrollLeft = 0;
  };

  // ---------- Pointer interactions ----------

  const updateMove = (clientX: number, clientY: number) => {
    const d = drag.current;
    if (!d || d.kind !== 'move') return;
    const s = useEditor.getState();
    const clip = s.project.clips[d.clipId];
    if (!clip) return;
    if (!d.started) {
      if (Math.hypot(clientX - d.x0, clientY - d.y0) < 4) return;
      d.started = true;
    }
    const pointerT = timeAt(clientX);
    let start = Math.max(0, pointerT - d.grab);
    let snapAt: number | null = null;
    const hit = rowAt(clientX, clientY);
    // Over empty space, keep the last valid placement instead of guessing.
    const row = hit?.empty ? null : hit;
    const overMain = row?.trackId && s.project.tracks.find((t) => t.id === row.trackId)?.kind === 'main';
    if (s.snapping && !overMain) {
      const snap = nearestSnap(d.snaps, [start, start + clip.duration], 8 / s.pxPerSec);
      if (snap) {
        start = Math.max(0, start + snap.delta);
        snapAt = snap.at;
      }
    }
    const placement = placementFor(s.project, clip.type, clip.duration, clip.id, pointerT, start, row) ?? d.placement;
    d.placement = placement;
    setVisual({
      ghost: placement ? { clip, row: placement.row, start: placement.start } : null,
      insertTime: placement?.insertTime ?? null,
      insertRow: placement?.insertTime !== undefined ? placement.row : null,
      snap: placement?.insertTime !== undefined ? null : snapAt,
      targetRow: placement?.row ?? null,
      dragging: clip.id,
    });
  };

  const updateTrim = (clientX: number) => {
    const d = drag.current;
    if (!d || d.kind !== 'trim') return;
    const s = useEditor.getState();
    let delta = (clientX - d.x0) / s.pxPerSec;
    let snapAt: number | null = null;
    if (s.snapping && !(d.edge === 'start' && d.onMain)) {
      const edgeT = d.edge === 'start' ? d.orig.start : clipEnd(d.orig);
      const hit = nearestSnap(d.snaps, [edgeT + delta], 8 / s.pxPerSec);
      if (hit) {
        delta += hit.delta;
        snapAt = hit.at;
      }
    }
    let applied = 0;
    updateGesture((p) => {
      applied = trimClip(p as Project, s.assets, d.clipId, d.edge, delta);
    });
    const edgeNow = d.edge === 'start' ? d.orig.start + applied : clipEnd(d.orig) + applied;
    setVisual({ ...NO_VISUAL, snap: snapAt !== null && Math.abs(edgeNow - snapAt) < 1e-6 ? snapAt : null });
  };

  const autoScroll = () => {
    autoScrollRaf.current = requestAnimationFrame(autoScroll);
    const el = scrollRef.current;
    const lp = lastPointer.current;
    const d = drag.current;
    if (!el || !lp || !d || d.kind === 'scrub' || (d.kind === 'move' && !d.started)) return;
    const r = el.getBoundingClientRect();
    let dx = 0;
    if (lp.x < r.left + HEADER_W + 30) dx = -Math.min(20, (r.left + HEADER_W + 30 - lp.x) / 2 + 2);
    else if (lp.x > r.right - 30) dx = Math.min(20, (lp.x - (r.right - 30)) / 2 + 2);
    if (dx === 0) return;
    const before = el.scrollLeft;
    el.scrollLeft = Math.max(0, before + dx);
    if (el.scrollLeft === before) return;
    if (d.kind === 'move') updateMove(lp.x, lp.y);
    else updateTrim(lp.x);
  };

  const onWindowMove = (e: PointerEvent) => {
    lastPointer.current = { x: e.clientX, y: e.clientY };
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'move') updateMove(e.clientX, e.clientY);
    else if (d.kind === 'trim') updateTrim(e.clientX);
    else engine.seek(Math.max(0, timeAt(e.clientX)));
  };

  const onWindowUp = () => {
    window.removeEventListener('pointermove', onWindowMove);
    window.removeEventListener('pointerup', onWindowUp);
    window.removeEventListener('pointercancel', onWindowUp);
    cancelAnimationFrame(autoScrollRaf.current);
    const d = drag.current;
    drag.current = null;
    lastPointer.current = null;
    setVisual(NO_VISUAL);
    if (!d) return;
    if (d.kind === 'trim') endGesture();
    if (d.kind === 'move' && d.started && d.placement) {
      const s = useEditor.getState();
      const clip = s.project.clips[d.clipId];
      if (!clip) return;
      const t = d.placement.target;
      const track = s.project.tracks.find((tr) => tr.id === clip.trackId);
      // Skip no-op drops so they don't create empty undo steps.
      if (t.kind === 'main' && track?.kind === 'main') {
        const others = clipsOnTrack(s.project, clip.trackId, clip.id);
        const currentIndex = others.filter((o) => o.start < clip.start).length;
        if (currentIndex === t.index) return;
      }
      if (t.kind === 'track' && t.trackId === clip.trackId && Math.abs(d.placement.start - clip.start) < 1e-6) return;
      moveClip(d.clipId, t);
    }
  };

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('.tl-head')) return;
    // preventDefault below keeps focus where it is; commit any half-typed
    // inspector value to the current clip before the selection changes.
    blurEditable();
    const s = useEditor.getState();
    if (s.exporting) return;
    const clipEl = target.closest('[data-clip-id]') as HTMLElement | null;
    const trimEl = target.closest('[data-trim]') as HTMLElement | null;
    if (clipEl) {
      const id = clipEl.dataset.clipId!;
      const clip = s.project.clips[id];
      if (!clip) return;
      if (s.playing) engine.pause();
      select(id);
      const edge = trimEl?.dataset.trim as 'start' | 'end' | undefined;
      const snaps = snapPoints(s.project, id, s.currentTime);
      if (edge) {
        const onMain = s.project.tracks.find((t) => t.id === clip.trackId)?.kind === 'main';
        beginGesture();
        drag.current = { kind: 'trim', clipId: id, edge, x0: e.clientX, orig: clip, onMain, snaps };
      } else {
        drag.current = {
          kind: 'move',
          clipId: id,
          x0: e.clientX,
          y0: e.clientY,
          grab: timeAt(e.clientX) - clip.start,
          started: false,
          placement: null,
          snaps,
        };
      }
    } else {
      select(null);
      engine.seek(Math.max(0, timeAt(e.clientX)));
      drag.current = { kind: 'scrub' };
    }
    e.preventDefault();
    lastPointer.current = { x: e.clientX, y: e.clientY };
    window.addEventListener('pointermove', onWindowMove);
    window.addEventListener('pointerup', onWindowUp);
    window.addEventListener('pointercancel', onWindowUp);
    cancelAnimationFrame(autoScrollRaf.current);
    autoScrollRaf.current = requestAnimationFrame(autoScroll);
  };

  // ---------- Library drag & drop ----------

  const libraryPlacement = (e: DragEvent): { assetId: string; placement: Placement } | null => {
    const assetId = libraryDrag.assetId;
    if (!assetId) return null;
    const s = useEditor.getState();
    const asset = s.assets[assetId];
    if (!asset || asset.status !== 'ready') return null;
    const type: Clip['type'] = asset.kind;
    const dur = asset.kind === 'image' ? DEFAULT_IMAGE_DURATION : asset.duration;
    const t = Math.max(0, timeAt(e.clientX));
    let start = t;
    let snapAt: number | null = null;
    const row = rowAt(e.clientX, e.clientY);
    if (s.snapping) {
      const hit = nearestSnap(snapPoints(s.project, null, s.currentTime), [start, start + dur], 8 / s.pxPerSec);
      if (hit) {
        start = Math.max(0, start + hit.delta);
        snapAt = hit.at;
      }
    }
    const placement = placementFor(s.project, type, dur, undefined, t, start, row);
    if (!placement) return null;
    const ghost: Clip = { ...clipFromAsset(asset), id: '__ghost__', start: placement.start };
    setVisual({
      ghost: { clip: ghost, row: placement.row, start: placement.start },
      insertTime: placement.insertTime ?? null,
      insertRow: placement.insertTime !== undefined ? placement.row : null,
      snap: placement.insertTime !== undefined ? null : snapAt,
      targetRow: placement.row,
      dragging: null,
    });
    return { assetId, placement };
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!libraryDrag.assetId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    libraryPlacement(e);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!libraryDrag.assetId) return;
    e.preventDefault();
    e.stopPropagation();
    const r = libraryPlacement(e);
    setVisual(NO_VISUAL);
    libraryDrag.assetId = null;
    if (r) addAssetToTimeline(r.assetId, r.placement.target);
  };

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !scrollRef.current?.contains(next)) setVisual(NO_VISUAL);
  };

  // ---------- Render ----------

  const overlayLabels = useMemo(() => {
    const labels = new Map<string, string>();
    const overlays = project.tracks.filter((t) => t.kind === 'overlay');
    overlays.forEach((t, i) => labels.set(t.id, `Layer ${overlays.length - i}`));
    project.tracks.filter((t) => t.kind === 'audio').forEach((t, i) => labels.set(t.id, `Audio ${i + 1}`));
    return labels;
  }, [project.tracks]);

  const draggingId = visual.dragging;
  const ghostFor = (row: string) => {
    if (!visual.ghost || visual.ghost.row !== row) return null;
    const g = visual.ghost;
    const asset = g.clip.type === 'text' ? undefined : assets[g.clip.assetId];
    const track = project.tracks.find((t) => t.id === row);
    const h = track ? rowHeight(track) : ZONE_H;
    return <ClipView clip={g.clip} asset={asset} pps={pps} height={h} selected={false} ghost left={g.start} />;
  };

  const sel = selectedId ? project.clips[selectedId] : undefined;

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="tl-toolbar">
        <button className="icon-btn" title="Split (Ctrl+B)" aria-label="Split" disabled={!canSplit} onClick={splitAtPlayhead}>
          <Scissors size={16} />
        </button>
        <button className="icon-btn" title="Delete (Del)" aria-label="Delete" disabled={!sel} onClick={deleteSelected}>
          <Trash2 size={16} />
        </button>
        <button className="icon-btn" title="Duplicate (Ctrl+D)" aria-label="Duplicate" disabled={!sel} onClick={duplicateSelected}>
          <Copy size={16} />
        </button>
        <span className="sep" />
        <button
          className={`icon-btn ${snapping ? 'active' : ''}`}
          title={snapping ? 'Snapping on' : 'Snapping off'}
          aria-label="Snapping"
          aria-pressed={snapping}
          onClick={() => setSnapping(!snapping)}
        >
          <Magnet size={16} />
        </button>
        <div className="spacer" />
        <button className="icon-btn" title="Zoom out" aria-label="Zoom out" onClick={() => zoomTo(pps / 1.5)}>
          <ZoomOut size={16} />
        </button>
        <input
          className="zoom-slider"
          type="range"
          aria-label="Timeline zoom"
          min={0}
          max={100}
          step={0.5}
          value={zoomToSlider(pps)}
          style={{ ['--fill' as string]: `${zoomToSlider(pps)}%` }}
          onChange={(e) => zoomTo(sliderToZoom(Number(e.target.value)))}
        />
        <button className="icon-btn" title="Zoom in" aria-label="Zoom in" onClick={() => zoomTo(pps * 1.5)}>
          <ZoomIn size={16} />
        </button>
        <button className="icon-btn" title="Fit timeline" aria-label="Fit timeline" onClick={fit} disabled={duration <= 0}>
          <Expand size={16} />
        </button>
      </div>
      <div className="tl-ruler-row">
        <div className="tl-corner">{formatTime(currentTime)}</div>
        <Ruler
          pps={pps}
          scrollLeft={scrollLeft}
          width={Math.max(0, viewW - HEADER_W)}
          onScrub={(clientX) => {
            const el = scrollRef.current;
            if (!el) return;
            const r = el.getBoundingClientRect();
            const t = (clientX - r.left - HEADER_W + el.scrollLeft - LANE_PAD) / pps;
            engine.seek(Math.max(0, t));
          }}
        />
      </div>
      <div
        className="tl-scroll"
        ref={scrollRef}
        data-testid="timeline-scroll"
        onScroll={(e) => setScrollLeft((e.target as HTMLDivElement).scrollLeft)}
        onPointerDown={onPointerDown}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragLeave={onDragLeave}
      >
        <div className="tl-content" style={{ width: HEADER_W + laneWidth }}>
          <div className={`tl-dropzone tl-row ${visual.targetRow === 'zone:top' ? 'active' : ''}`} data-row="zone:top" style={{ height: ZONE_H }}>
            <div className="tl-head" style={{ height: ZONE_H }} />
            <div className="tl-dropzone-lane tl-lane" style={{ width: laneWidth, height: ZONE_H }}>
              {ghostFor('zone:top')}
            </div>
          </div>
          {project.tracks.map((track) => {
            const clips = clipsOnTrack(project, track.id);
            const h = rowHeight(track);
            const label = track.kind === 'main' ? 'Main' : (overlayLabels.get(track.id) ?? '');
            return (
              <div
                key={track.id}
                className={`tl-row ${track.kind}${visual.targetRow === track.id ? ' target' : ''}`}
                data-row={track.id}
                data-track-kind={track.kind}
              >
                <TrackHead track={track} label={label} />
                <div className="tl-lane" style={{ width: laneWidth, height: h }}>
                  {clips.map((c) => (
                    <ClipView
                      key={c.id}
                      clip={c}
                      asset={c.type === 'text' ? undefined : assets[c.assetId]}
                      pps={pps}
                      height={h}
                      selected={c.id === selectedId}
                      dimmed={track.hidden || c.id === draggingId}
                    />
                  ))}
                  {track.kind === 'main' && (
                    <TransitionMarkers
                      clips={clips}
                      pps={pps}
                      selectedId={selectedId}
                      onOpen={(id) => {
                        select(id);
                        setLeftTab('transitions');
                      }}
                    />
                  )}
                  {track.kind === 'main' && clips.length === 0 && (
                    <div className="tl-empty-hint">Drag videos and photos here, or click + on a media item</div>
                  )}
                  {visual.insertRow === track.id && visual.insertTime !== null && (
                    <div className="insert-line" style={{ left: timeToX(visual.insertTime, pps), top: -2, height: h + 4 }} />
                  )}
                  {ghostFor(track.id)}
                </div>
              </div>
            );
          })}
          <div className={`tl-dropzone tl-row ${visual.targetRow === 'zone:bottom' ? 'active' : ''}`} data-row="zone:bottom" style={{ height: ZONE_H }}>
            <div className="tl-head" style={{ height: ZONE_H }} />
            <div className="tl-dropzone-lane tl-lane" style={{ width: laneWidth, height: ZONE_H }}>
              {ghostFor('zone:bottom')}
            </div>
          </div>
          <Playhead pps={pps} />
          {visual.snap !== null && <div className="snap-line" style={{ left: HEADER_W + timeToX(visual.snap, pps) }} />}
        </div>
      </div>
    </section>
  );
}
