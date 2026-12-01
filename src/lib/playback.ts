// Live preview engine. One muted <video> element per visible video clip is kept
// in sync with the timeline clock; audio is scheduled with Web Audio from decoded
// buffers using the same code as export.

import { renderFrame, type FrameProvider } from '../render/compositor';
import { setCurrentTime, setPlaying, useEditor } from '../store/editor';
import type { MediaVisualClip, Project, VideoClip } from '../types';
import { audioEvents, scheduleEvent } from './audioMix';
import { getMedia, imageFor, onAudioDecoded } from './media';
import { isActiveAt, projectDuration, trackById } from './timeline';

interface VideoSlot {
  el: HTMLVideoElement;
  assetId: string;
  lastUsed: number;
  pendingSeek: number | null;
}

const PRELOAD_AHEAD = 1.5;
const RESYNC_THRESHOLD = 0.25;
const SLOT_TTL_MS = 8000;
const MAX_SLOTS = 16;

class PlaybackEngine {
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private dirty = true;
  private slots = new Map<string, VideoSlot>();
  private host: HTMLDivElement | null = null;

  private audioCtx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sources: AudioBufferSourceNode[] = [];
  /** Timeline time `t0` is heard at context time `ctx0`. */
  private clock = { t0: 0, ctx0: 0, perf0: 0, useAudio: false };
  private playToken = 0;

  private readonly frames: FrameProvider = {
    frame: (clip: MediaVisualClip) => {
      if (clip.type === 'image') return imageFor(clip.assetId);
      const slot = this.slots.get(clip.id);
      if (!slot || slot.el.readyState < 2) return null;
      return slot.el;
    },
  };

  constructor() {
    useEditor.subscribe((s, prev) => {
      if (
        s.project !== prev.project ||
        s.assets !== prev.assets ||
        s.currentTime !== prev.currentTime ||
        s.selectedClipId !== prev.selectedClipId
      ) {
        this.dirty = true;
      }
      if (s.playing && s.project !== prev.project) this.rescheduleAudio();
    });
    onAudioDecoded(() => {
      if (useEditor.getState().playing) this.rescheduleAudio();
    });
    if (typeof document !== 'undefined' && document.fonts) {
      document.fonts.addEventListener('loadingdone', () => this.invalidate());
    }
  }

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    this.ctx2d = canvas.getContext('2d');
    this.dirty = true;
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  detach(canvas: HTMLCanvasElement): void {
    if (this.canvas !== canvas) return;
    this.canvas = null;
    this.ctx2d = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  invalidate(): void {
    this.dirty = true;
  }

  get isPlaying(): boolean {
    return useEditor.getState().playing;
  }

  // ---------- Transport ----------

  async play(): Promise<void> {
    const s = useEditor.getState();
    if (s.playing || s.exporting) return;
    const duration = projectDuration(s.project);
    if (duration <= 0) return;
    let t0 = s.currentTime;
    if (t0 >= duration - 1e-3) t0 = 0;
    const token = ++this.playToken;

    const ctx = this.ensureAudioContext();
    if (ctx && ctx.state !== 'running') {
      try {
        await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 800))]);
      } catch {
        // Fall back to the wall clock below.
      }
    }
    if (token !== this.playToken) return; // paused meanwhile

    const useAudio = !!ctx && ctx.state === 'running';
    this.clock = {
      t0,
      ctx0: useAudio && ctx ? ctx.currentTime + 0.12 : 0,
      perf0: performance.now(),
      useAudio,
    };
    setCurrentTime(t0);
    setPlaying(true);
    this.scheduleAudio(t0);
    this.dirty = true;
  }

  pause(): void {
    this.playToken++;
    const s = useEditor.getState();
    if (!s.playing) return;
    const t = this.clockTime();
    this.stopAudio();
    setPlaying(false);
    for (const slot of this.slots.values()) slot.el.pause();
    setCurrentTime(Math.min(t, projectDuration(s.project)));
    this.dirty = true;
  }

  toggle(): void {
    if (useEditor.getState().playing) this.pause();
    else void this.play();
  }

  /** Moves the playhead; pauses first if playing. */
  seek(t: number): void {
    if (useEditor.getState().playing) this.pause();
    setCurrentTime(t);
  }

  private clockTime(): number {
    const c = this.clock;
    if (c.useAudio && this.audioCtx && this.audioCtx.state === 'running') {
      const ctx = this.audioCtx;
      let now = ctx.currentTime;
      const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
      if (ts && ts.contextTime && ts.performanceTime) {
        now = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
      } else {
        now -= ctx.outputLatency || ctx.baseLatency || 0;
      }
      return c.t0 + Math.max(0, now - c.ctx0);
    }
    return c.t0 + (performance.now() - c.perf0) / 1000;
  }

  // ---------- Audio ----------

  private ensureAudioContext(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    try {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      const master = ctx.createGain();
      master.connect(ctx.destination);
      this.audioCtx = ctx;
      this.master = master;
      return ctx;
    } catch {
      return null;
    }
  }

  private stopAudio(at?: number) {
    for (const src of this.sources) {
      try {
        if (at !== undefined) src.stop(at);
        else src.stop();
      } catch {
        // already stopped
      }
    }
    if (at === undefined) {
      for (const src of this.sources) src.disconnect();
    }
    this.sources = [];
  }

  private scheduleAudio(fromTl: number) {
    const ctx = this.audioCtx;
    const master = this.master;
    if (!ctx || !master || !this.clock.useAudio) return;
    const { t0, ctx0 } = this.clock;
    const project = useEditor.getState().project;
    const end = projectDuration(project);
    for (const ev of audioEvents(project)) {
      const src = scheduleEvent(ctx, master, ev, fromTl, end, (tl) => ctx0 + (tl - t0));
      if (src) this.sources.push(src);
    }
  }

  /** Swaps in a fresh schedule (after an edit) without a gap or a clock jump. */
  private rescheduleAudio() {
    const ctx = this.audioCtx;
    if (!ctx || !this.clock.useAudio || !useEditor.getState().playing) return;
    const switchAt = Math.max(ctx.currentTime + 0.04, this.clock.ctx0);
    const fromTl = this.clock.t0 + (switchAt - this.clock.ctx0);
    const old = this.sources;
    this.sources = [];
    for (const src of old) {
      try {
        src.stop(switchAt);
      } catch {
        // already stopped
      }
    }
    this.scheduleAudio(fromTl);
  }

  // ---------- Video ----------

  private ensureHost(): HTMLDivElement {
    if (!this.host) {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';
      document.body.appendChild(host);
      this.host = host;
    }
    return this.host;
  }

  private slotFor(clip: VideoClip): VideoSlot | null {
    let slot = this.slots.get(clip.id);
    if (slot && slot.assetId !== clip.assetId) {
      this.destroySlot(clip.id);
      slot = undefined;
    }
    if (slot) return slot;
    const media = getMedia(clip.assetId);
    if (!media) return null;
    if (this.slots.size >= MAX_SLOTS) this.evictOldest();
    const el = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    el.disablePictureInPicture = true;
    el.src = media.url;
    const created: VideoSlot = { el, assetId: clip.assetId, lastUsed: performance.now(), pendingSeek: null };
    el.addEventListener('seeked', () => {
      if (created.pendingSeek !== null) {
        const next = created.pendingSeek;
        created.pendingSeek = null;
        el.currentTime = next;
      }
      this.dirty = true;
    });
    el.addEventListener('loadeddata', () => (this.dirty = true));
    this.ensureHost().appendChild(el);
    this.slots.set(clip.id, created);
    return created;
  }

  private destroySlot(id: string) {
    const slot = this.slots.get(id);
    if (!slot) return;
    slot.el.pause();
    slot.el.removeAttribute('src');
    slot.el.load();
    slot.el.remove();
    this.slots.delete(id);
  }

  private evictOldest() {
    let oldest: string | null = null;
    let t = Infinity;
    for (const [id, s] of this.slots) {
      if (s.lastUsed < t) {
        t = s.lastUsed;
        oldest = id;
      }
    }
    if (oldest) this.destroySlot(oldest);
  }

  private requestSeek(slot: VideoSlot, target: number) {
    const el = slot.el;
    if (el.seeking) {
      slot.pendingSeek = target;
      return;
    }
    if (Math.abs(el.currentTime - target) < 0.008) return;
    el.currentTime = target;
  }

  private syncVideos(project: Project, t: number, playing: boolean) {
    const now = performance.now();
    const needed = new Set<string>();
    for (const c of Object.values(project.clips)) {
      if (c.type !== 'video') continue;
      const track = trackById(project, c.trackId);
      if (!track || track.hidden) continue;
      const active = isActiveAt(c, t);
      const upcoming = !active && c.start > t && c.start - t < PRELOAD_AHEAD;
      if (!active && !upcoming) continue;
      const slot = this.slotFor(c);
      if (!slot) continue;
      needed.add(c.id);
      slot.lastUsed = now;
      const el = slot.el;
      const target = active ? c.inPoint + (t - c.start) * c.speed : c.inPoint;
      if (active && playing) {
        if (el.playbackRate !== c.speed) el.playbackRate = c.speed;
        if (el.paused) {
          if (Math.abs(el.currentTime - target) > 0.04) el.currentTime = target;
          el.play().catch(() => {
            /* muted autoplay is always allowed; ignore transient aborts */
          });
        } else if (!el.seeking && Math.abs(el.currentTime - target) > RESYNC_THRESHOLD * Math.max(1, c.speed)) {
          el.currentTime = target;
        }
      } else {
        if (!el.paused) el.pause();
        this.requestSeek(slot, target);
      }
    }
    for (const [id, slot] of this.slots) {
      if (needed.has(id)) continue;
      if (!slot.el.paused) slot.el.pause();
      if (!project.clips[id] || now - slot.lastUsed > SLOT_TTL_MS) this.destroySlot(id);
    }
  }

  // ---------- Frame loop ----------

  private tick = () => {
    this.raf = requestAnimationFrame(this.tick);
    const s = useEditor.getState();
    let t = s.currentTime;
    if (s.playing) {
      const duration = projectDuration(s.project);
      t = this.clockTime();
      if (t >= duration) {
        t = duration;
        this.pause();
        setCurrentTime(duration);
      } else {
        setCurrentTime(t);
      }
      this.dirty = true;
    }
    if (s.exporting) return;
    this.syncVideos(s.project, t, s.playing && useEditor.getState().playing);
    if (!this.dirty || !this.canvas || !this.ctx2d) return;
    this.dirty = false;
    const project = useEditor.getState().project;
    // Hold the last frame exactly at the end instead of showing black.
    const end = projectDuration(project);
    const drawT = end > 0 && t >= end ? Math.max(0, end - 1 / (project.settings.fps || 30)) : t;
    renderFrame(this.ctx2d, {
      project,
      assets: useEditor.getState().assets,
      t: drawT,
      width: this.canvas.width,
      height: this.canvas.height,
      frames: this.frames,
      placeholders: true,
    });
  };

  /** Releases every media element (e.g. before export or when starting a new project). */
  releaseAll(): void {
    this.pause();
    for (const id of [...this.slots.keys()]) this.destroySlot(id);
  }
}

export const engine = new PlaybackEngine();
