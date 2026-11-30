// Runtime registry for imported media (blobs, object URLs, decoded images and
// audio) plus the import pipeline: probing, thumbnails and waveforms.

import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import type { AssetKind } from '../types';
import { computePeaks, decodeAudioFile } from './audioDecode';
import { clamp, withTimeout } from './util';

interface MediaEntry {
  blob: Blob;
  url: string;
  image?: HTMLImageElement;
  /** undefined = not decoded (yet), null = no audio */
  audio?: AudioBuffer | null;
  audioPromise?: Promise<AudioBuffer | null>;
  thumbnails: string[];
}

const registry = new Map<string, MediaEntry>();
const audioListeners = new Set<(assetId: string) => void>();

export function registerMedia(id: string, blob: Blob): MediaEntry {
  const existing = registry.get(id);
  if (existing) return existing;
  const entry: MediaEntry = { blob, url: URL.createObjectURL(blob), thumbnails: [] };
  registry.set(id, entry);
  return entry;
}

export function getMedia(id: string): MediaEntry | undefined {
  return registry.get(id);
}

export function releaseMedia(id: string): void {
  const e = registry.get(id);
  if (!e) return;
  URL.revokeObjectURL(e.url);
  for (const t of e.thumbnails) URL.revokeObjectURL(t);
  registry.delete(id);
}

export function releaseAllMedia(): void {
  for (const id of [...registry.keys()]) releaseMedia(id);
}

export function imageFor(id: string): HTMLImageElement | null {
  const img = registry.get(id)?.image;
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}

export function audioBufferFor(id: string): AudioBuffer | null {
  return registry.get(id)?.audio ?? null;
}

export function onAudioDecoded(cb: (assetId: string) => void): () => void {
  audioListeners.add(cb);
  return () => audioListeners.delete(cb);
}

/** Decodes (once) and caches the asset's audio. Resolves to null if it has none. */
export function decodeAssetAudio(id: string): Promise<AudioBuffer | null> {
  const e = registry.get(id);
  if (!e) return Promise.resolve(null);
  if (!e.audioPromise) {
    e.audioPromise = decodeAudioFile(e.blob).then(
      (buf) => {
        e.audio = buf;
        for (const l of audioListeners) l(id);
        return buf;
      },
      (err: unknown) => {
        e.audio = null;
        throw err;
      },
    );
  }
  return e.audioPromise;
}

export function waveformFor(buffer: AudioBuffer): { peaks: Float32Array; rate: number } {
  const rate = 100;
  return { peaks: computePeaks(buffer, rate), rate };
}

// ---------- Import ----------

const VIDEO_EXT = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv', '3gp'];
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'weba'];
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'];

export function detectKind(file: File): AssetKind | null {
  const t = file.type;
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('image/') && t !== 'image/svg+xml') return 'image';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (VIDEO_EXT.includes(ext)) return 'video';
  if (AUDIO_EXT.includes(ext)) return 'audio';
  if (IMAGE_EXT.includes(ext)) return 'image';
  return null;
}

function mediaErrorMessage(err: MediaError | null): string {
  if (!err) return 'The file could not be opened';
  switch (err.code) {
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return "This format or codec isn't supported by your browser";
    case MediaError.MEDIA_ERR_DECODE:
      return 'The file appears to be corrupted';
    default:
      return 'The file could not be opened';
  }
}

export function loadMetadata(el: HTMLMediaElement, url: string, timeoutMs = 20000): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('error', onErr);
    };
    const onMeta = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error(mediaErrorMessage(el.error)));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out while reading the file'));
    }, timeoutMs);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('error', onErr);
    el.preload = 'metadata';
    el.src = url;
  });
}

/** Seeks and resolves once the frame at `t` can be drawn. */
export function seekElement(el: HTMLMediaElement, t: number, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(el.currentTime - t) < 1e-4 && el.readyState >= 2 && !el.seeking) {
      resolve();
      return;
    }
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener('seeked', onSeeked);
      el.removeEventListener('error', onSeeked);
    };
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(onSeeked, timeoutMs);
    el.addEventListener('seeked', onSeeked);
    el.addEventListener('error', onSeeked);
    el.currentTime = t;
  });
}

async function finiteDuration(el: HTMLMediaElement, blob: Blob): Promise<number> {
  if (Number.isFinite(el.duration) && el.duration > 0) return el.duration;
  // Files written by MediaRecorder often report Infinity: ask the demuxer...
  try {
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    try {
      const d = await withTimeout(input.computeDuration(), 15000, 'timeout');
      if (Number.isFinite(d) && d > 0) return d;
    } finally {
      input.dispose();
    }
  } catch {
    // ...or fall back to seeking far past the end.
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      el.removeEventListener('durationchange', onChange);
      resolve(Number.isFinite(el.duration) ? el.duration : 0);
    };
    const onChange = () => {
      if (Number.isFinite(el.duration)) done();
    };
    const timer = setTimeout(done, 10000);
    el.addEventListener('durationchange', onChange);
    el.currentTime = 1e101;
  });
}

/** null = the demuxer couldn't tell (decode later decides). */
async function probeHasAudio(blob: Blob): Promise<boolean | null> {
  try {
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    try {
      if (!(await input.canRead())) return null;
      return (await input.getPrimaryAudioTrack()) !== null;
    } finally {
      input.dispose();
    }
  } catch {
    return null;
  }
}

export interface ProbeResult {
  kind: AssetKind;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export async function probeMedia(id: string, kind: AssetKind): Promise<ProbeResult> {
  const entry = registry.get(id);
  if (!entry) throw new Error('Media not registered');

  if (kind === 'image') {
    const img = new Image();
    img.decoding = 'async';
    img.src = entry.url;
    try {
      await withTimeout(img.decode(), 20000, 'Timed out while reading the image');
    } catch {
      throw new Error("This image format isn't supported by your browser");
    }
    entry.image = img;
    return { kind, duration: 0, width: img.naturalWidth, height: img.naturalHeight, hasAudio: false };
  }

  const el = kind === 'video' ? document.createElement('video') : document.createElement('audio');
  el.muted = true;
  try {
    await loadMetadata(el, entry.url);
    const duration = await finiteDuration(el, entry.blob);
    if (!(duration > 0)) throw new Error('Could not determine the duration of this file');
    let width = 0;
    let height = 0;
    let resolvedKind: AssetKind = kind;
    if (el instanceof HTMLVideoElement) {
      width = el.videoWidth;
      height = el.videoHeight;
      if (!(width > 0 && height > 0)) resolvedKind = 'audio'; // audio-only file in a video container
    }
    const hasAudio = resolvedKind === 'audio' ? true : ((await probeHasAudio(entry.blob)) ?? true);
    return { kind: resolvedKind, duration, width, height, hasAudio };
  } finally {
    el.removeAttribute('src');
    el.load();
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type, quality);
  });
}

const THUMB_HEIGHT = 90;

export async function generateThumbnails(
  id: string,
  kind: AssetKind,
  duration: number,
  onProgress?: (thumbs: string[]) => void,
): Promise<string[]> {
  const entry = registry.get(id);
  if (!entry || kind === 'audio') return [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  if (kind === 'image') {
    const img = entry.image;
    if (!img) return [];
    canvas.height = THUMB_HEIGHT * 2;
    canvas.width = Math.max(2, Math.round((canvas.height * img.naturalWidth) / Math.max(1, img.naturalHeight)));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = URL.createObjectURL(await canvasToBlob(canvas, 'image/jpeg', 0.8));
    entry.thumbnails = [url];
    onProgress?.(entry.thumbnails);
    return entry.thumbnails;
  }

  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  try {
    await loadMetadata(v, entry.url);
    v.preload = 'auto';
    const vw = v.videoWidth || 16;
    const vh = v.videoHeight || 9;
    canvas.height = THUMB_HEIGHT;
    canvas.width = Math.max(2, Math.round((THUMB_HEIGHT * vw) / vh));
    const count = clamp(Math.ceil(duration / 1.5), 1, 40);
    const thumbs: string[] = [];
    for (let i = 0; i < count; i++) {
      const t = Math.min(Math.max(0, duration - 0.05), ((i + 0.5) * duration) / count);
      await seekElement(v, t);
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      thumbs.push(URL.createObjectURL(await canvasToBlob(canvas, 'image/jpeg', 0.72)));
      if (i === 0 || i === count - 1) {
        entry.thumbnails = [...thumbs];
        onProgress?.(entry.thumbnails);
      }
    }
    entry.thumbnails = thumbs;
    return thumbs;
  } finally {
    v.removeAttribute('src');
    v.load();
  }
}
