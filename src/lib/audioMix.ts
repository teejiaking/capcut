// Audio scheduling shared by live playback (AudioContext) and export
// (OfflineAudioContext), so both sound identical.

import type { AudibleClip, Project } from '../types';
import { isAudibleClip } from '../types';
import { audioBufferFor } from './media';
import { clamp } from './util';
import { clipEnd, clipsOnTrack, trackById } from './timeline';

export interface AudioEvent {
  clipId: string;
  buffer: AudioBuffer;
  start: number;
  end: number;
  inPoint: number;
  speed: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
}

/** Every audible clip with decoded audio, with fades widened to cover transition overlaps. */
export function audioEvents(project: Project): AudioEvent[] {
  const events: AudioEvent[] = [];
  const overlapByClip = new Map<string, { head: number; tail: number }>();
  const main = project.tracks.find((t) => t.kind === 'main');
  if (main) {
    const clips = clipsOnTrack(project, main.id);
    for (let i = 0; i < clips.length; i++) {
      const head = i > 0 ? Math.max(0, clipEnd(clips[i - 1]) - clips[i].start) : 0;
      const tail = i < clips.length - 1 ? Math.max(0, clipEnd(clips[i]) - clips[i + 1].start) : 0;
      overlapByClip.set(clips[i].id, { head, tail });
    }
  }
  for (const c of Object.values(project.clips)) {
    if (!isAudibleClip(c)) continue;
    const clip: AudibleClip = c;
    const track = trackById(project, clip.trackId);
    if (!track || track.muted || !(clip.volume > 0)) continue;
    const buffer = audioBufferFor(clip.assetId);
    if (!buffer) continue;
    const ov = overlapByClip.get(clip.id) ?? { head: 0, tail: 0 };
    const fadeIn = clamp(Math.max(clip.fadeIn, ov.head), 0, clip.duration);
    const fadeOut = clamp(Math.max(clip.fadeOut, ov.tail), 0, clip.duration);
    events.push({
      clipId: clip.id,
      buffer,
      start: clip.start,
      end: clipEnd(clip),
      inPoint: clip.inPoint,
      speed: clip.speed,
      volume: clip.volume,
      fadeIn,
      fadeOut,
    });
  }
  return events;
}

export function eventGain(ev: AudioEvent, tl: number): number {
  if (tl < ev.start || tl > ev.end) return 0;
  let g = ev.volume;
  if (ev.fadeIn > 0) g *= Math.min(1, (tl - ev.start) / ev.fadeIn);
  if (ev.fadeOut > 0) g *= Math.min(1, (ev.end - tl) / ev.fadeOut);
  return Math.max(0, g);
}

/**
 * Schedules the part of `ev` that falls inside [fromTl, toTl) (timeline seconds).
 * `ctxTimeFor` maps timeline time to the context's clock.
 */
export function scheduleEvent(
  ctx: BaseAudioContext,
  dest: AudioNode,
  ev: AudioEvent,
  fromTl: number,
  toTl: number,
  ctxTimeFor: (tl: number) => number,
): AudioBufferSourceNode | null {
  const s = Math.max(ev.start, fromTl);
  const e = Math.min(ev.end, toTl);
  if (e - s <= 1e-4) return null;
  const offset = ev.inPoint + (s - ev.start) * ev.speed;
  if (offset >= ev.buffer.duration) return null;

  const src = ctx.createBufferSource();
  src.buffer = ev.buffer;
  src.playbackRate.value = ev.speed;
  const gain = ctx.createGain();
  const when = ctxTimeFor(s);
  const stopAt = ctxTimeFor(e);

  if (ev.fadeIn > 0 || ev.fadeOut > 0) {
    const n = Math.max(2, Math.ceil((e - s) * 60) + 1);
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = eventGain(ev, s + ((e - s) * i) / (n - 1));
    gain.gain.value = curve[0];
    gain.gain.setValueCurveAtTime(curve, when, Math.max(1e-4, stopAt - when));
  } else {
    gain.gain.value = ev.volume;
  }
  src.connect(gain);
  gain.connect(dest);
  src.start(when, offset);
  src.stop(stopAt);
  return src;
}
