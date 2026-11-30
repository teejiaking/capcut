// Offline, frame-accurate export: every output frame is rendered with the same
// compositor as the preview, from frames decoded with WebCodecs, then encoded
// (H.264/AAC MP4 or VP9/Opus WebM) with Mediabunny.

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type InputVideoTrack,
  type VideoCodec,
  type WrappedCanvas,
} from 'mediabunny';
import { outputSize } from '../constants';
import { renderFrame, type FrameProvider } from '../render/compositor';
import { fontString } from '../render/text';
import type { Asset, MediaVisualClip, Project, VideoClip } from '../types';
import { audioEvents, scheduleEvent } from './audioMix';
import { decodeAssetAudio, getMedia, imageFor, seekElement, loadMetadata } from './media';
import { isActiveAt, projectDuration, trackById, type AssetMap } from './timeline';
import { sanitizeFilename } from './util';

export type ExportFormat = 'mp4' | 'webm';
export type ExportQuality = 'low' | 'medium' | 'high';

export interface ExportSettings {
  shortSide: number;
  fps: number;
  format: ExportFormat;
  quality: ExportQuality;
}

export interface ExportProgress {
  stage: 'preparing' | 'rendering' | 'finalizing';
  /** 0..1 */
  progress: number;
  /** performance.now() when this progress was reported */
  at: number;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  width: number;
  height: number;
  duration: number;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec;
}

const SAMPLE_RATE = 48000;
const AUDIO_CHUNK_SECONDS = 2;

export class ExportCancelledError extends Error {
  constructor() {
    super('Export cancelled');
  }
}

let aacRegistered = false;

async function ensureAac(): Promise<boolean> {
  const opts = { numberOfChannels: 2, sampleRate: SAMPLE_RATE };
  if (await canEncodeAudio('aac', opts)) return true;
  if (!aacRegistered) {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
    aacRegistered = true;
  }
  return canEncodeAudio('aac', opts);
}

interface Codecs {
  video: VideoCodec;
  audio: AudioCodec;
}

export async function pickCodecs(format: ExportFormat, width: number, height: number, fps: number): Promise<Codecs> {
  const videoOpts = { width, height, frameRate: fps, quality: new Quality('high') };
  if (format === 'mp4') {
    if (!(await canEncodeVideo('avc', videoOpts))) {
      throw new Error(`This browser can't encode H.264 at ${width}×${height}. Try a lower resolution or the WebM format.`);
    }
    if (!(await ensureAac())) throw new Error("This browser can't encode AAC audio. Try the WebM format.");
    return { video: 'avc', audio: 'aac' };
  }
  for (const v of ['vp9', 'vp8', 'av1'] as const) {
    if (await canEncodeVideo(v, videoOpts)) {
      if (!(await canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: SAMPLE_RATE }))) {
        throw new Error("This browser can't encode Opus audio. Try the MP4 format.");
      }
      return { video: v, audio: 'opus' };
    }
  }
  throw new Error(`This browser can't encode WebM video at ${width}×${height}. Try a lower resolution or MP4.`);
}

// ---------- Frame sources ----------

interface ClipFrames {
  next(): Promise<CanvasImageSource | null>;
  close(): Promise<void>;
}

/** Output frame indices at which the clip is visible (same test the compositor uses). */
function activeFrames(clip: VideoClip, fps: number): number[] {
  const out: number[] = [];
  const first = Math.max(0, Math.floor(clip.start * fps) - 1);
  const last = Math.ceil((clip.start + clip.duration) * fps) + 1;
  for (let n = first; n <= last; n++) if (isActiveAt(clip, n / fps)) out.push(n);
  return out;
}

class DecodedVideo {
  private inputs = new Map<string, Promise<{ input: Input; track: InputVideoTrack; first: number } | null>>();

  open(asset: Asset) {
    let p = this.inputs.get(asset.id);
    if (!p) {
      p = (async () => {
        const media = getMedia(asset.id);
        if (!media) return null;
        const input = new Input({ source: new BlobSource(media.blob), formats: ALL_FORMATS });
        try {
          const track = await input.getPrimaryVideoTrack();
          if (!track || !(await track.canDecode())) {
            input.dispose();
            return null;
          }
          const first = await track.getFirstTimestamp();
          return { input, track, first };
        } catch {
          input.dispose();
          return null;
        }
      })();
      this.inputs.set(asset.id, p);
    }
    return p;
  }

  async dispose() {
    for (const p of this.inputs.values()) {
      const v = await p.catch(() => null);
      v?.input.dispose();
    }
    this.inputs.clear();
  }
}

async function sinkFrames(decoded: DecodedVideo, clip: VideoClip, asset: Asset, fps: number): Promise<ClipFrames | null> {
  const opened = await decoded.open(asset);
  if (!opened) return null;
  const { track, first } = opened;
  const sink = new CanvasSink(track, { poolSize: 1 });
  const timestamps = activeFrames(clip, fps).map((n) =>
    Math.max(first, clip.inPoint + (n / fps - clip.start) * clip.speed),
  );
  const iter = sink.canvasesAtTimestamps(timestamps);
  let last: WrappedCanvas | null = null;
  return {
    async next() {
      const r = await iter.next();
      if (!r.done && r.value) last = r.value;
      return last ? last.canvas : null;
    },
    async close() {
      await iter.return(undefined);
    },
  };
}

/** Fallback for files the demuxer can't read: seek a <video> element per frame. */
async function elementFrames(clip: VideoClip, fps: number): Promise<ClipFrames | null> {
  const media = getMedia(clip.assetId);
  if (!media) return null;
  const el = document.createElement('video');
  el.muted = true;
  el.preload = 'auto';
  await loadMetadata(el, media.url);
  const frames = activeFrames(clip, fps);
  let i = 0;
  return {
    async next() {
      if (frames.length === 0) return null;
      const n = frames[Math.min(i++, frames.length - 1)];
      const target = Math.min(clip.inPoint + (n / fps - clip.start) * clip.speed, Math.max(0, el.duration - 1e-3));
      await seekElement(el, target);
      return el.readyState >= 2 ? el : null;
    },
    async close() {
      el.removeAttribute('src');
      el.load();
    },
  };
}

async function loadFonts(project: Project) {
  if (!document.fonts) return;
  const loads: Promise<unknown>[] = [];
  for (const c of Object.values(project.clips)) {
    if (c.type === 'text') loads.push(document.fonts.load(fontString(c.style, 48), c.text || 'A').catch(() => undefined));
  }
  await Promise.all(loads);
  await document.fonts.ready;
}

// ---------- Export ----------

export async function exportProject(
  project: Project,
  assets: AssetMap,
  settings: ExportSettings,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
): Promise<ExportResult> {
  const duration = projectDuration(project);
  if (duration <= 0) throw new Error('The timeline is empty');
  const { fps } = settings;
  const { w: width, h: height } = outputSize(project.settings.aspect, settings.shortSide);
  const frameCount = Math.max(1, Math.ceil(duration * fps - 1e-6));
  const outDuration = frameCount / fps;
  const check = () => {
    if (signal.aborted) throw new ExportCancelledError();
  };

  onProgress({ stage: 'preparing', progress: 0, at: performance.now() });
  const codecs = await pickCodecs(settings.format, width, height, fps);
  check();

  // Make sure every audible asset is decoded before mixing.
  const audible = new Set<string>();
  for (const c of Object.values(project.clips)) {
    if ((c.type === 'video' || c.type === 'audio') && assets[c.assetId]?.hasAudio) audible.add(c.assetId);
  }
  await Promise.all([...audible].map((id) => decodeAssetAudio(id).catch(() => null)));
  await loadFonts(project);
  check();

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D is not available');

  const quality = new Quality(settings.quality);
  const output = new Output({
    format: settings.format === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const videoSource = new CanvasSource(canvas, { codec: codecs.video, quality, keyFrameInterval: 2 });
  output.addVideoTrack(videoSource, { frameRate: fps });
  const audioSource = new AudioBufferSource({ codec: codecs.audio, quality });
  output.addAudioTrack(audioSource);

  const decoded = new DecodedVideo();
  const providers = new Map<string, ClipFrames | null>();
  const currentFrames = new Map<string, CanvasImageSource | null>();
  const frameProvider: FrameProvider = {
    frame: (clip: MediaVisualClip) => (clip.type === 'image' ? imageFor(clip.assetId) : (currentFrames.get(clip.id) ?? null)),
  };
  const videoClips = Object.values(project.clips).filter(
    (c): c is VideoClip => c.type === 'video' && !trackById(project, c.trackId)?.hidden,
  );

  const events = audioEvents(project);
  const totalSamples = Math.round(outDuration * SAMPLE_RATE);
  let samplesDone = 0;
  const pushAudioUntil = async (tl: number) => {
    while (samplesDone < totalSamples && samplesDone / SAMPLE_RATE < tl) {
      const len = Math.min(AUDIO_CHUNK_SECONDS * SAMPLE_RATE, totalSamples - samplesDone);
      const from = samplesDone / SAMPLE_RATE;
      const to = (samplesDone + len) / SAMPLE_RATE;
      const offline = new OfflineAudioContext(2, len, SAMPLE_RATE);
      for (const ev of events) scheduleEvent(offline, offline.destination, ev, from, to, (x) => x - from);
      const rendered = await offline.startRendering();
      await audioSource.add(rendered);
      samplesDone += len;
    }
  };

  try {
    await output.start();
    let lastReport = 0;
    for (let n = 0; n < frameCount; n++) {
      check();
      const t = n / fps;
      await pushAudioUntil(t + 1);

      currentFrames.clear();
      for (const clip of videoClips) {
        if (!isActiveAt(clip, t)) {
          const p = providers.get(clip.id);
          if (p && t >= clip.start + clip.duration) {
            await p.close();
            providers.set(clip.id, null);
          }
          continue;
        }
        let p = providers.get(clip.id);
        if (p === undefined) {
          const asset = assets[clip.assetId];
          p = asset ? ((await sinkFrames(decoded, clip, asset, fps)) ?? (await elementFrames(clip, fps).catch(() => null))) : null;
          providers.set(clip.id, p);
        }
        currentFrames.set(clip.id, p ? await p.next() : null);
      }

      renderFrame(ctx, { project, assets, t, width, height, frames: frameProvider });
      await videoSource.add(t, 1 / fps);

      const now = performance.now();
      if (now - lastReport > 100) {
        lastReport = now;
        onProgress({ stage: 'rendering', progress: (n + 1) / frameCount, at: now });
      }
    }
    await pushAudioUntil(Infinity);
    check();
    onProgress({ stage: 'finalizing', progress: 1, at: performance.now() });
    await output.finalize();
  } catch (e) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => undefined);
    throw e;
  } finally {
    for (const p of providers.values()) await p?.close().catch(() => undefined);
    await decoded.dispose();
  }

  const buffer = output.target.buffer;
  if (!buffer) throw new Error('The encoder produced no data');
  const mime = settings.format === 'mp4' ? 'video/mp4' : 'video/webm';
  return {
    blob: new Blob([buffer], { type: mime }),
    filename: `${sanitizeFilename(project.name)}.${settings.format}`,
    width,
    height,
    duration: outDuration,
    videoCodec: codecs.video,
    audioCodec: codecs.audio,
  };
}
