import { produce, type Draft } from 'immer';
import { create } from 'zustand';
import {
  ASPECT_RATIOS,
  ASPECT_ORDER,
  DEFAULT_IMAGE_DURATION,
  DEFAULT_PX_PER_SEC,
  DEFAULT_TEXT_DURATION,
  DEFAULT_TEXT_STYLE,
  DEFAULT_TRANSFORM,
  MIN_CLIP_DURATION,
  NEUTRAL_ADJUST,
  NO_ANIMATION,
  NO_TRANSITION,
  TIME_EPS,
  type TextPreset,
} from '../constants';
import {
  clipEnd,
  duplicateClip,
  findOrCreateFreeTrack,
  isActiveAt,
  mainInsertIndex,
  mainTrack,
  normalizeProject,
  placeClip,
  projectDuration,
  removeClip,
  setClipSpeed,
  splitClip,
  trackById,
  type DropTarget,
} from '../lib/timeline';
import { clamp, uid } from '../lib/util';
import type {
  AspectRatio,
  Asset,
  AudioClip,
  Clip,
  ImageClip,
  Project,
  TextClip,
  Transition,
  VideoClip,
} from '../types';
import { isMediaVisualClip } from '../types';

export type LeftTab = 'media' | 'text' | 'stickers' | 'transitions' | 'filters';

export interface Toast {
  id: string;
  kind: 'info' | 'error' | 'success';
  message: string;
}

export interface EditorState {
  project: Project;
  assets: Record<string, Asset>;
  selectedClipId: string | null;
  currentTime: number;
  playing: boolean;
  pxPerSec: number;
  snapping: boolean;
  leftTab: LeftTab;
  exportOpen: boolean;
  /** True while an export is rendering; editing is blocked. */
  exporting: boolean;
  toasts: Toast[];
  past: Project[];
  future: Project[];
  /** Set once the saved draft has been restored (or there was none). */
  hydrated: boolean;
}

const MAX_HISTORY = 150;

export function createEmptyProject(): Project {
  return {
    id: uid('p_'),
    name: 'Untitled project',
    settings: {
      aspect: '16:9',
      background: { mode: 'color', color: '#000000', blur: 40 },
      fps: 30,
    },
    tracks: [{ id: uid('t_'), kind: 'main', muted: false, hidden: false }],
    clips: {},
  };
}

export const useEditor = create<EditorState>()(() => ({
  project: createEmptyProject(),
  assets: {},
  selectedClipId: null,
  currentTime: 0,
  playing: false,
  pxPerSec: DEFAULT_PX_PER_SEC,
  snapping: true,
  leftTab: 'media',
  exportOpen: false,
  exporting: false,
  toasts: [],
  past: [],
  future: [],
  hydrated: false,
}));

const get = useEditor.getState;
const set = useEditor.setState;

// ---------- History ----------

const historyMeta = { lastKey: null as string | null, lastTime: 0 };
let gestureBase: Project | null = null;

type Recipe = (p: Draft<Project>) => void;

function produceProject(base: Project, recipe: Recipe, prefer?: readonly string[]): Project {
  const assets = get().assets;
  const preferSet = prefer ? new Set(prefer) : undefined;
  return produce(base, (d) => {
    recipe(d);
    normalizeProject(d as Project, assets, preferSet);
  });
}

function afterHistoryChange() {
  const s = get();
  const patch: Partial<EditorState> = {};
  if (s.selectedClipId && !s.project.clips[s.selectedClipId]) patch.selectedClipId = null;
  const dur = projectDuration(s.project);
  if (s.currentTime > dur) patch.currentTime = dur;
  if (Object.keys(patch).length) set(patch);
}

export interface CommitOptions {
  /** Consecutive commits with the same key (e.g. dragging a slider) merge into one undo step. */
  coalesce?: string;
  /** Clips that should move if an overlap must be resolved. */
  prefer?: readonly string[];
}

export function commit(recipe: Recipe, opts: CommitOptions = {}): boolean {
  const s = get();
  if (s.exporting) return false;
  const next = produceProject(s.project, recipe, opts.prefer);
  if (next === s.project) return false;
  const now = performance.now();
  const merge = !!opts.coalesce && opts.coalesce === historyMeta.lastKey && now - historyMeta.lastTime < 1500;
  historyMeta.lastKey = opts.coalesce ?? null;
  historyMeta.lastTime = now;
  set({
    project: next,
    past: merge ? s.past : [...s.past, s.project].slice(-MAX_HISTORY),
    future: [],
  });
  afterHistoryChange();
  return true;
}

/** Start of a drag: subsequent `updateGesture` calls re-apply from this snapshot. */
export function beginGesture(): void {
  gestureBase = get().project;
  historyMeta.lastKey = null;
}

export function updateGesture(recipe: Recipe, prefer?: readonly string[]): void {
  if (!gestureBase || get().exporting) return;
  set({ project: produceProject(gestureBase, recipe, prefer) });
}

export function endGesture(): void {
  if (!gestureBase) return;
  const base = gestureBase;
  gestureBase = null;
  const s = get();
  if (s.project !== base) set({ past: [...s.past, base].slice(-MAX_HISTORY), future: [] });
  afterHistoryChange();
}

export function cancelGesture(): void {
  if (!gestureBase) return;
  set({ project: gestureBase });
  gestureBase = null;
}

export function gestureActive(): boolean {
  return gestureBase !== null;
}

function reviveReferencedAssets() {
  const s = get();
  const revive: Record<string, Asset> = {};
  for (const c of Object.values(s.project.clips)) {
    if (c.type === 'text') continue;
    const a = s.assets[c.assetId];
    if (a?.removed) revive[a.id] = { ...a, removed: false };
  }
  if (Object.keys(revive).length) set({ assets: { ...s.assets, ...revive } });
}

export function undo(): void {
  const s = get();
  if (s.exporting || gestureBase || s.past.length === 0) return;
  const prev = s.past[s.past.length - 1];
  set({ project: prev, past: s.past.slice(0, -1), future: [s.project, ...s.future].slice(0, MAX_HISTORY) });
  historyMeta.lastKey = null;
  reviveReferencedAssets();
  afterHistoryChange();
}

export function redo(): void {
  const s = get();
  if (s.exporting || gestureBase || s.future.length === 0) return;
  const next = s.future[0];
  set({ project: next, past: [...s.past, s.project].slice(-MAX_HISTORY), future: s.future.slice(1) });
  historyMeta.lastKey = null;
  reviveReferencedAssets();
  afterHistoryChange();
}

// ---------- UI ----------

export function toast(message: string, kind: Toast['kind'] = 'info'): void {
  const id = uid('toast_');
  set((s) => ({ toasts: [...s.toasts, { id, kind, message }].slice(-4) }));
  setTimeout(() => dismissToast(id), kind === 'error' ? 7000 : 3500);
}

export function dismissToast(id: string): void {
  set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function select(clipId: string | null): void {
  if (get().selectedClipId !== clipId) set({ selectedClipId: clipId });
}

export function setLeftTab(tab: LeftTab): void {
  set({ leftTab: tab });
}

export function setCurrentTime(t: number): void {
  const dur = projectDuration(get().project);
  const v = clamp(Number.isFinite(t) ? t : 0, 0, dur);
  if (v !== get().currentTime) set({ currentTime: v });
}

export function setPxPerSec(v: number): void {
  set({ pxPerSec: v });
}

export function setSnapping(on: boolean): void {
  set({ snapping: on });
}

// ---------- Assets ----------

export function putAsset(asset: Asset): void {
  set((s) => ({ assets: { ...s.assets, [asset.id]: asset } }));
}

export function patchAsset(id: string, patch: Partial<Asset>): void {
  set((s) => {
    const a = s.assets[id];
    if (!a) return {};
    return { assets: { ...s.assets, [id]: { ...a, ...patch } } };
  });
}

export function clipsUsingAsset(assetId: string): Clip[] {
  return Object.values(get().project.clips).filter((c) => c.type !== 'text' && c.assetId === assetId);
}

/** Hides the asset from the library and removes its clips (undo brings both back). */
export function removeAsset(assetId: string): void {
  const used = clipsUsingAsset(assetId);
  if (used.length) {
    commit((p) => {
      for (const c of used) removeClip(p as Project, c.id);
    });
  }
  patchAsset(assetId, { removed: true });
}

// ---------- Clip factories ----------

function baseVisual() {
  return {
    transform: { ...DEFAULT_TRANSFORM },
    fit: 'contain' as const,
    filter: 'none',
    adjust: { ...NEUTRAL_ADJUST },
    animIn: { ...NO_ANIMATION },
    animOut: { ...NO_ANIMATION },
  };
}

export function clipFromAsset(asset: Asset): Clip {
  const common = { id: uid('c_'), trackId: '', start: 0 };
  if (asset.kind === 'video') {
    const c: VideoClip = {
      ...common,
      ...baseVisual(),
      type: 'video',
      assetId: asset.id,
      inPoint: 0,
      speed: 1,
      duration: asset.duration,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      transitionIn: { ...NO_TRANSITION },
    };
    return c;
  }
  if (asset.kind === 'image') {
    const c: ImageClip = {
      ...common,
      ...baseVisual(),
      type: 'image',
      assetId: asset.id,
      duration: DEFAULT_IMAGE_DURATION,
      transitionIn: { ...NO_TRANSITION },
    };
    return c;
  }
  const c: AudioClip = {
    ...common,
    type: 'audio',
    assetId: asset.id,
    inPoint: 0,
    speed: 1,
    duration: asset.duration,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
  };
  return c;
}

function closestAspect(w: number, h: number): AspectRatio {
  const r = w / h;
  let best: AspectRatio = '16:9';
  let bestDiff = Infinity;
  for (const a of ASPECT_ORDER) {
    const { w: aw, h: ah } = ASPECT_RATIOS[a];
    const diff = Math.abs(Math.log(r / (aw / ah)));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = a;
    }
  }
  return best;
}

/** Adds an asset to the timeline. Without a target: main track at the playhead (visual) or a free audio track. */
export function addAssetToTimeline(assetId: string, target?: DropTarget): string | null {
  const s = get();
  const asset = s.assets[assetId];
  if (!asset || asset.status !== 'ready') {
    toast(asset?.status === 'error' ? `Can't use "${asset.name}": ${asset.error ?? 'unsupported file'}` : 'This file is still loading', 'error');
    return null;
  }
  if (asset.kind !== 'image' && asset.duration < MIN_CLIP_DURATION) {
    toast('This clip is too short to edit', 'error');
    return null;
  }
  const clip = clipFromAsset(asset);
  const t = s.currentTime;
  const isEmpty = Object.keys(s.project.clips).length === 0;
  let matchedAspect = null as AspectRatio | null;

  const ok = commit((d) => {
    const p = d as Project;
    p.clips[clip.id] = clip;
    if (isEmpty && clip.type !== 'audio' && asset.width > 0 && asset.height > 0) {
      matchedAspect = closestAspect(asset.width, asset.height);
      p.settings.aspect = matchedAspect;
    }
    let tgt = target;
    if (!tgt) {
      if (clip.type === 'audio') {
        const track = findOrCreateFreeTrack(p, 'audio', t, clip.duration, clip.id);
        tgt = { kind: 'track', trackId: track.id, start: t };
      } else {
        tgt = { kind: 'main', index: mainInsertIndex(p, t, clip.id) };
      }
    }
    placeClip(p, clip.id, tgt);
  });
  if (!ok) return null;
  const placed = get().project.clips[clip.id];
  if (!placed) return null;
  set({ selectedClipId: clip.id });
  if (!target && trackById(get().project, placed.trackId)?.kind === 'main') {
    setCurrentTime(clipEnd(placed));
  }
  if (matchedAspect && matchedAspect !== s.project.settings.aspect) {
    toast(`Canvas set to ${matchedAspect} to match your first clip`, 'info');
  }
  return clip.id;
}

export function addTextClip(preset?: TextPreset, overrides?: Partial<TextClip>): string | null {
  const s = get();
  const t = s.currentTime;
  const clip: TextClip = {
    id: uid('c_'),
    trackId: '',
    type: 'text',
    start: t,
    duration: DEFAULT_TEXT_DURATION,
    text: preset?.text ?? 'Add text',
    style: { ...DEFAULT_TEXT_STYLE, ...(preset?.style ?? {}) },
    transform: { ...DEFAULT_TRANSFORM },
    animIn: { ...NO_ANIMATION },
    animOut: { ...NO_ANIMATION },
    ...overrides,
  };
  const ok = commit((d) => {
    const p = d as Project;
    const track = findOrCreateFreeTrack(p, 'overlay', clip.start, clip.duration);
    clip.trackId = track.id;
    p.clips[clip.id] = clip;
  });
  if (!ok) return null;
  set({ selectedClipId: clip.id });
  return clip.id;
}

export function addSticker(emoji: string): string | null {
  return addTextClip(undefined, {
    text: emoji,
    style: { ...DEFAULT_TEXT_STYLE, fontSize: 220, shadowBlur: 0, shadowOffset: 0 },
  });
}

// ---------- Editing ----------

export function updateClip(id: string, recipe: (c: Draft<Clip>) => void, opts: CommitOptions = {}): void {
  commit((p) => {
    const c = p.clips[id];
    if (c) recipe(c);
  }, opts);
}

export function moveClip(id: string, target: DropTarget): void {
  commit((p) => placeClip(p as Project, id, target), { prefer: [id] });
}

export function splitableClipAt(t: number): Clip | null {
  const s = get();
  const ok = (c: Clip) => isActiveAt(c, t) && t - c.start >= MIN_CLIP_DURATION - TIME_EPS && clipEnd(c) - t >= MIN_CLIP_DURATION - TIME_EPS;
  const sel = s.selectedClipId ? s.project.clips[s.selectedClipId] : null;
  if (sel && ok(sel)) return sel;
  const main = mainTrack(s.project);
  const onMain = Object.values(s.project.clips)
    .filter((c) => c.trackId === main.id && ok(c))
    .sort((a, b) => b.start - a.start);
  return onMain[0] ?? null;
}

export function splitAtPlayhead(): void {
  const s = get();
  const t = s.currentTime;
  const target = splitableClipAt(t);
  if (!target) {
    toast('Move the playhead over a clip to split it');
    return;
  }
  commit((p) => {
    splitClip(p as Project, target.id, t);
  });
  set({ selectedClipId: target.id });
}

export function deleteSelected(): void {
  const id = get().selectedClipId;
  if (!id) return;
  commit((p) => removeClip(p as Project, id));
  set({ selectedClipId: null });
}

export function duplicateSelected(): void {
  const id = get().selectedClipId;
  if (!id) return;
  let newId = null as string | null;
  commit((p) => {
    newId = duplicateClip(p as Project, id);
  });
  if (newId) set({ selectedClipId: newId });
}

export function setSpeed(id: string, speed: number): void {
  commit((p) => setClipSpeed(p as Project, id, speed), { coalesce: `${id}:speed`, prefer: [id] });
}

export function setClipDuration(id: string, duration: number): void {
  commit(
    (p) => {
      const c = p.clips[id];
      if (c && (c.type === 'image' || c.type === 'text')) c.duration = Math.max(MIN_CLIP_DURATION, duration);
    },
    { prefer: [id] },
  );
}

export function setTransition(clipId: string, transition: Transition): void {
  commit(
    (p) => {
      const c = p.clips[clipId];
      if (c && isMediaVisualClip(c as Clip)) (c as Draft<VideoClip | ImageClip>).transitionIn = { ...transition };
    },
    { coalesce: `${clipId}:transition` },
  );
}

export function applyTransitionToAll(transition: Transition): void {
  commit((d) => {
    const p = d as Project;
    const main = mainTrack(p);
    for (const c of Object.values(p.clips)) {
      if (c.trackId === main.id && isMediaVisualClip(c)) c.transitionIn = { ...transition };
    }
  });
}

export function toggleTrack(trackId: string, field: 'muted' | 'hidden'): void {
  commit((p) => {
    const t = p.tracks.find((x) => x.id === trackId);
    if (t) t[field] = !t[field];
  });
}

export function updateSettings(recipe: (p: Draft<Project>) => void, coalesce?: string): void {
  commit(recipe, { coalesce });
}

export function extractAudio(clipId: string): void {
  const s = get();
  const c = s.project.clips[clipId];
  if (!c || c.type !== 'video') return;
  const asset = s.assets[c.assetId];
  if (!asset?.hasAudio) {
    toast('This clip has no audio to extract');
    return;
  }
  const audio: AudioClip = {
    id: uid('c_'),
    trackId: '',
    type: 'audio',
    assetId: c.assetId,
    start: c.start,
    duration: c.duration,
    inPoint: c.inPoint,
    speed: c.speed,
    volume: c.volume > 0 ? c.volume : 1,
    fadeIn: c.fadeIn,
    fadeOut: c.fadeOut,
  };
  commit((d) => {
    const p = d as Project;
    audio.trackId = findOrCreateFreeTrack(p, 'audio', audio.start, audio.duration).id;
    p.clips[audio.id] = audio;
    const v = p.clips[clipId];
    if (v && v.type === 'video') v.volume = 0;
  });
  set({ selectedClipId: audio.id });
  toast('Audio extracted to its own track', 'success');
}

export function setPlaying(playing: boolean): void {
  if (get().playing !== playing) set({ playing });
}

export function setExportOpen(open: boolean): void {
  set({ exportOpen: open });
}

export function setExporting(exporting: boolean): void {
  set({ exporting });
}

/** Replaces the whole document (used by draft restore and "New project"). */
export function loadDocument(project: Project, assets: Record<string, Asset>): void {
  const fixed = produce(project, (d) => normalizeProject(d as Project, assets));
  set({
    project: fixed,
    assets,
    past: [],
    future: [],
    selectedClipId: null,
    currentTime: 0,
    playing: false,
  });
  historyMeta.lastKey = null;
}

export function setHydrated(): void {
  set({ hydrated: true });
}

if (import.meta.env.DEV) {
  (window as unknown as { __cutroom: unknown }).__cutroom = { useEditor };
}
