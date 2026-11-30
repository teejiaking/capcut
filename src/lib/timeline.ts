// Pure timeline operations. Every function mutates the project passed in (an immer
// draft in practice) and keeps these invariants, enforced by `normalizeProject`:
//
//  * exactly one main track; tracks are ordered overlays → main → audio
//  * the main track is magnetic: clips are packed from t=0 with no gaps. Two
//    neighbours overlap only when the later one has a transition.
//  * clips never overlap on overlay/audio tracks
//  * sourced clips (video/audio) never read outside their media
//  * empty overlay/audio tracks are removed

import {
  MAX_SPEED,
  MIN_CLIP_DURATION,
  MIN_SPEED,
  NO_ANIMATION,
  NO_TRANSITION,
  TIME_EPS,
} from '../constants';
import type { Asset, Clip, Project, Track, TrackKind } from '../types';
import { isAudibleClip, isMediaVisualClip, isSourcedClip, isVisualClip } from '../types';
import { clamp, roundTime, uid } from './util';

export type AssetMap = Record<string, Asset>;

export const clipEnd = (c: Clip): number => c.start + c.duration;

export function mainTrack(p: Project): Track {
  const t = p.tracks.find((tr) => tr.kind === 'main');
  if (!t) throw new Error('Project has no main track');
  return t;
}

export function trackById(p: Project, id: string): Track | undefined {
  return p.tracks.find((t) => t.id === id);
}

export function clipsOnTrack(p: Project, trackId: string, excludeId?: string): Clip[] {
  const out: Clip[] = [];
  for (const c of Object.values(p.clips)) {
    if (c.trackId === trackId && c.id !== excludeId) out.push(c);
  }
  return out.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

export function projectDuration(p: Project): number {
  let d = 0;
  for (const c of Object.values(p.clips)) d = Math.max(d, clipEnd(c));
  return roundTime(d);
}

export function trackAccepts(kind: TrackKind, clip: Pick<Clip, 'type'>): boolean {
  if (kind === 'main') return clip.type === 'video' || clip.type === 'image';
  if (kind === 'overlay') return clip.type !== 'audio';
  return clip.type === 'audio';
}

export function isActiveAt(c: Clip, t: number): boolean {
  return t >= c.start - TIME_EPS && t < clipEnd(c) - TIME_EPS;
}

export function activeClipsOnTrack(p: Project, trackId: string, t: number): Clip[] {
  return clipsOnTrack(p, trackId).filter((c) => isActiveAt(c, t));
}

/**
 * Visual tracks in paint order: main first (bottom), then overlays from the one
 * directly above main up to the top-most one.
 */
export function visualTracksBottomUp(p: Project): Track[] {
  const mainIdx = p.tracks.findIndex((t) => t.kind === 'main');
  const out: Track[] = [];
  if (mainIdx >= 0) out.push(p.tracks[mainIdx]);
  for (let i = mainIdx - 1; i >= 0; i--) {
    if (p.tracks[i].kind === 'overlay') out.push(p.tracks[i]);
  }
  return out;
}

/** Longest timeline duration the clip can have given its media and in-point. */
export function maxClipDuration(c: Clip, assets: AssetMap): number {
  if (!isSourcedClip(c)) return Infinity;
  const a = assets[c.assetId];
  if (!a || !(a.duration > 0)) return Infinity;
  return Math.max(0, (a.duration - c.inPoint) / c.speed);
}

/** Deep copy that also works on immer drafts (structuredClone rejects proxies). */
export function cloneClip<T extends Clip>(c: T): T {
  return JSON.parse(JSON.stringify(c)) as T;
}

function overlaps(a: Clip, b: Clip): boolean {
  return a.start < clipEnd(b) - TIME_EPS && b.start < clipEnd(a) - TIME_EPS;
}

export function isRangeFree(p: Project, trackId: string, start: number, duration: number, excludeId?: string): boolean {
  const end = start + duration;
  return clipsOnTrack(p, trackId, excludeId).every((c) => !(start < clipEnd(c) - TIME_EPS && c.start < end - TIME_EPS));
}

/** Closest start time to `desired` where a clip of `duration` fits on the track. */
export function nearestFreeStart(
  p: Project,
  trackId: string,
  desired: number,
  duration: number,
  excludeId?: string,
): number {
  desired = Math.max(0, desired);
  const clips = clipsOnTrack(p, trackId, excludeId);
  let best = Infinity;
  let bestDist = Infinity;
  let gapStart = 0;
  const consider = (g0: number, g1: number) => {
    if (g1 - g0 < duration - TIME_EPS) return;
    const cand = clamp(desired, g0, Math.max(g0, g1 - duration));
    const dist = Math.abs(cand - desired);
    if (dist < bestDist - TIME_EPS) {
      bestDist = dist;
      best = cand;
    }
  };
  for (const c of clips) {
    consider(gapStart, c.start);
    gapStart = Math.max(gapStart, clipEnd(c));
  }
  consider(gapStart, Infinity);
  return roundTime(best);
}

/** Index at which a clip dropped at `time` lands among the main track clips. */
export function mainInsertIndex(p: Project, time: number, excludeId?: string): number {
  const clips = clipsOnTrack(p, mainTrack(p).id, excludeId);
  let idx = 0;
  for (const c of clips) {
    if (c.start + c.duration / 2 < time) idx++;
  }
  return idx;
}

/** Timeline position of the boundary in front of main-track insertion index `index`. */
export function mainInsertTime(p: Project, index: number, excludeId?: string): number {
  const clips = clipsOnTrack(p, mainTrack(p).id, excludeId);
  if (clips.length === 0) return 0;
  if (index >= clips.length) return clipEnd(clips[clips.length - 1]);
  return clips[index].start;
}

/** Re-orders main track clips so `clipId` sits at `index`, then packs the track. */
function placeInMain(p: Project, clipId: string, index: number) {
  const main = mainTrack(p);
  const others = clipsOnTrack(p, main.id, clipId);
  const idx = clamp(index, 0, others.length);
  const ordered = [...others.slice(0, idx), p.clips[clipId], ...others.slice(idx)];
  ordered.forEach((c, i) => {
    c.trackId = main.id;
    c.start = i; // temporary ordering key; compactMain assigns real positions
  });
  compactMain(p);
}

export function compactMain(p: Project): void {
  const main = mainTrack(p);
  const clips = clipsOnTrack(p, main.id);
  let prev: Clip | null = null;
  for (const c of clips) {
    if (!prev) {
      c.start = 0;
    } else {
      let overlap = 0;
      if (isMediaVisualClip(c) && c.transitionIn.type !== 'none') {
        overlap = Math.min(c.transitionIn.duration, prev.duration / 2, c.duration / 2);
      }
      c.start = roundTime(prev.start + prev.duration - Math.max(0, overlap));
    }
    prev = c;
  }
}

/** Overlap (seconds) between main-track clip `c` and the clip before it. */
export function mainHeadOverlap(p: Project, c: Clip): number {
  const clips = clipsOnTrack(p, c.trackId);
  const i = clips.findIndex((x) => x.id === c.id);
  if (i <= 0) return 0;
  return Math.max(0, roundTime(clipEnd(clips[i - 1]) - c.start));
}

export interface NewTrackPlacement {
  kind: 'overlay' | 'audio';
  /** Insert at the very top (overlay) / bottom (audio), or next to an existing track. */
  near?: string;
}

export function createTrack(p: Project, placement: NewTrackPlacement): Track {
  const track: Track = { id: uid('t_'), kind: placement.kind, muted: false, hidden: false };
  const nearIdx = placement.near ? p.tracks.findIndex((t) => t.id === placement.near) : -1;
  if (placement.kind === 'overlay') {
    // Directly above the reference track, or at the very top.
    const at = nearIdx >= 0 && p.tracks[nearIdx].kind !== 'audio' ? nearIdx : 0;
    p.tracks.splice(at, 0, track);
  } else {
    const at = nearIdx >= 0 && p.tracks[nearIdx].kind !== 'overlay' ? nearIdx + 1 : p.tracks.length;
    p.tracks.splice(at, 0, track);
  }
  return track;
}

/** Finds a free track of the given kind for [start, start+duration), creating one if needed. */
export function findOrCreateFreeTrack(
  p: Project,
  kind: 'overlay' | 'audio',
  start: number,
  duration: number,
  excludeId?: string,
): Track {
  // Overlays: prefer tracks nearest to main (bottom-most overlay first) so new
  // layers stack upwards. Audio: prefer the top-most audio track.
  const candidates = p.tracks.filter((t) => t.kind === kind);
  if (kind === 'overlay') candidates.reverse();
  for (const t of candidates) {
    if (isRangeFree(p, t.id, start, duration, excludeId)) return t;
  }
  return createTrack(p, { kind });
}

export type DropTarget =
  | { kind: 'main'; index: number }
  | { kind: 'track'; trackId: string; start: number }
  | { kind: 'new-track'; trackKind: 'overlay' | 'audio'; start: number };

function resetMainOnlyProps(c: Clip) {
  if (isMediaVisualClip(c)) c.transitionIn = { ...NO_TRANSITION };
}

/** Puts an existing clip (already in `p.clips`) at the drop target. */
export function placeClip(p: Project, clipId: string, target: DropTarget): void {
  const c = p.clips[clipId];
  if (!c) return;
  const fromMain = trackById(p, c.trackId)?.kind === 'main';
  if (target.kind === 'main') {
    if (!trackAccepts('main', c)) return;
    placeInMain(p, clipId, target.index);
    return;
  }
  let track: Track | undefined;
  let desired: number;
  if (target.kind === 'track') {
    track = trackById(p, target.trackId);
    if (!track || track.kind === 'main' || !trackAccepts(track.kind, c)) return;
    desired = target.start;
  } else {
    if (!trackAccepts(target.trackKind, c)) return;
    track = createTrack(p, { kind: target.trackKind });
    desired = target.start;
  }
  if (fromMain) resetMainOnlyProps(c);
  c.trackId = track.id;
  c.start = nearestFreeStart(p, track.id, desired, c.duration, c.id);
  if (fromMain) compactMain(p);
}

/** Splits the clip at timeline time `t`. Returns the id of the new right-hand clip. */
export function splitClip(p: Project, clipId: string, t: number): string | null {
  const c = p.clips[clipId];
  if (!c) return null;
  const offset = roundTime(t - c.start);
  if (offset < MIN_CLIP_DURATION - TIME_EPS || c.duration - offset < MIN_CLIP_DURATION - TIME_EPS) return null;
  const right = cloneClip(c);
  right.id = uid('c_');
  right.start = roundTime(c.start + offset);
  right.duration = roundTime(c.duration - offset);
  c.duration = offset;
  if (isSourcedClip(c) && isSourcedClip(right)) right.inPoint = roundTime(c.inPoint + offset * c.speed);
  if (isVisualClip(c) && isVisualClip(right)) {
    c.animOut = { ...NO_ANIMATION };
    right.animIn = { ...NO_ANIMATION };
  }
  if (isAudibleClip(c) && isAudibleClip(right)) {
    c.fadeOut = 0;
    right.fadeIn = 0;
  }
  if (isMediaVisualClip(right)) right.transitionIn = { ...NO_TRANSITION };
  p.clips[right.id] = right;
  return right.id;
}

/**
 * Trims one edge of a clip by `delta` seconds (positive = towards the right),
 * clamped to media bounds, neighbours and the minimum length. On the magnetic
 * main track the clip stays packed and later clips ripple.
 * Returns the delta that was actually applied.
 */
export function trimClip(
  p: Project,
  assets: AssetMap,
  clipId: string,
  edge: 'start' | 'end',
  delta: number,
): number {
  const c = p.clips[clipId];
  if (!c) return 0;
  const track = trackById(p, c.trackId);
  if (!track) return 0;
  const isMain = track.kind === 'main';
  const speed = isSourcedClip(c) ? c.speed : 1;
  const minDur = Math.min(MIN_CLIP_DURATION, c.duration);

  if (edge === 'start') {
    let lo = -Infinity;
    const hi = c.duration - minDur;
    if (isSourcedClip(c)) lo = Math.max(lo, -c.inPoint / speed);
    if (!isMain) {
      lo = Math.max(lo, -c.start);
      const before = clipsOnTrack(p, track.id, c.id).filter((o) => clipEnd(o) <= c.start + TIME_EPS);
      if (before.length) lo = Math.max(lo, clipEnd(before[before.length - 1]) - c.start);
    }
    const d = roundTime(clamp(delta, lo, Math.max(lo, hi)));
    if (!isMain) c.start = roundTime(c.start + d);
    c.duration = roundTime(c.duration - d);
    if (isSourcedClip(c)) c.inPoint = Math.max(0, roundTime(c.inPoint + d * speed));
    if (isMain) compactMain(p);
    return d;
  }

  const lo = minDur - c.duration;
  let hi = maxClipDuration(c, assets) - c.duration;
  if (!isMain) {
    const after = clipsOnTrack(p, track.id, c.id).filter((o) => o.start >= clipEnd(c) - TIME_EPS);
    if (after.length) hi = Math.min(hi, after[0].start - clipEnd(c));
  }
  const d = roundTime(clamp(delta, lo, Math.max(lo, hi)));
  c.duration = roundTime(c.duration + d);
  if (isMain) compactMain(p);
  return d;
}

export function removeClip(p: Project, clipId: string): void {
  const c = p.clips[clipId];
  if (!c) return;
  const wasMain = trackById(p, c.trackId)?.kind === 'main';
  delete p.clips[clipId];
  if (wasMain) compactMain(p);
}

export function duplicateClip(p: Project, clipId: string): string | null {
  const c = p.clips[clipId];
  if (!c) return null;
  const copy = cloneClip(c);
  copy.id = uid('c_');
  const track = trackById(p, c.trackId);
  if (!track) return null;
  if (track.kind === 'main') {
    resetMainOnlyProps(copy);
    // Ordering key strictly between this clip and the next one.
    copy.start = c.start + 1e-4;
    p.clips[copy.id] = copy;
    compactMain(p);
  } else {
    copy.start = nearestFreeStart(p, track.id, clipEnd(c), c.duration);
    p.clips[copy.id] = copy;
  }
  return copy.id;
}

export function setClipSpeed(p: Project, clipId: string, speed: number): void {
  const c = p.clips[clipId];
  if (!c || !isSourcedClip(c)) return;
  const s = clamp(speed, MIN_SPEED, MAX_SPEED);
  const span = c.duration * c.speed;
  c.speed = s;
  c.duration = roundTime(span / s);
}

/**
 * Restores every invariant listed at the top of this file. Clips listed in
 * `prefer` are the ones that get moved when an overlap has to be resolved.
 */
export function normalizeProject(p: Project, assets: AssetMap, prefer?: ReadonlySet<string>): void {
  // 1. Track invariants.
  let mains = p.tracks.filter((t) => t.kind === 'main');
  if (mains.length === 0) {
    p.tracks.push({ id: uid('t_'), kind: 'main', muted: false, hidden: false });
    mains = p.tracks.filter((t) => t.kind === 'main');
  }
  const mainId = mains[0].id;
  if (mains.length > 1) {
    for (const extra of mains.slice(1)) extra.kind = 'overlay';
  }
  const rank = (t: Track) => (t.kind === 'overlay' ? 0 : t.kind === 'main' ? 1 : 2);
  const ordered = p.tracks.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i);
  if (ordered.some((o, i) => o.i !== i)) {
    p.tracks.splice(0, p.tracks.length, ...ordered.map((o) => o.t));
  }

  // 2. Clip sanity: orphans, wrong track kinds, media bounds, rounding.
  const misplaced: Clip[] = [];
  for (const c of Object.values(p.clips)) {
    const track = trackById(p, c.trackId);
    if (!track) {
      delete p.clips[c.id];
      continue;
    }
    if (!trackAccepts(track.kind, c)) misplaced.push(c);
    if (isSourcedClip(c)) {
      c.speed = clamp(Number.isFinite(c.speed) ? c.speed : 1, MIN_SPEED, MAX_SPEED);
      c.inPoint = Math.max(0, roundTime(c.inPoint));
      const a = assets[c.assetId];
      if (a && a.duration > 0) {
        const minSpan = Math.min(MIN_CLIP_DURATION * c.speed, a.duration);
        c.inPoint = clamp(c.inPoint, 0, Math.max(0, a.duration - minSpan));
        const maxDur = Math.floor(((a.duration - c.inPoint) / c.speed) * 1e6) / 1e6;
        c.duration = clamp(roundTime(c.duration), Math.min(MIN_CLIP_DURATION, maxDur), maxDur);
      } else {
        c.duration = Math.max(MIN_CLIP_DURATION, roundTime(c.duration));
      }
    } else {
      c.duration = Math.max(MIN_CLIP_DURATION, roundTime(c.duration));
    }
    c.start = Math.max(0, roundTime(c.start));
  }
  for (const c of misplaced) {
    if (isMediaVisualClip(c)) resetMainOnlyProps(c);
    const kind = c.type === 'audio' ? 'audio' : 'overlay';
    c.trackId = findOrCreateFreeTrack(p, kind, c.start, c.duration, c.id).id;
  }

  // 3. Magnetic main track.
  compactMain(p);

  // 4. No overlaps on free tracks: bump the offending clip to another track.
  const bumped: Clip[] = [];
  for (const track of p.tracks) {
    if (track.id === mainId) continue;
    const accepted: Clip[] = [];
    for (const c of clipsOnTrack(p, track.id)) {
      const hit = accepted.find((a) => overlaps(a, c));
      if (!hit) {
        accepted.push(c);
      } else if (prefer?.has(hit.id) && !prefer.has(c.id)) {
        accepted.splice(accepted.indexOf(hit), 1, c);
        bumped.push(hit);
      } else {
        bumped.push(c);
      }
    }
  }
  for (const c of bumped) {
    const src = c.trackId;
    const kind = c.type === 'audio' ? 'audio' : 'overlay';
    // Temporarily detach so the source track's own clips are considered.
    c.trackId = '__detached__';
    const candidates = p.tracks.filter((t) => t.kind === kind && t.id !== src);
    const free = candidates.find((t) => isRangeFree(p, t.id, c.start, c.duration, c.id));
    c.trackId = (free ?? createTrack(p, { kind, near: src })).id;
  }

  // 5. Drop empty overlay/audio tracks.
  const used = new Set(Object.values(p.clips).map((c) => c.trackId));
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const t = p.tracks[i];
    if (t.kind !== 'main' && !used.has(t.id)) p.tracks.splice(i, 1);
  }
}
