import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';

/** Longer sources are not decoded into memory (≈ 23 MB per minute, stereo 48 kHz). */
export const MAX_DECODED_AUDIO_SECONDS = 30 * 60;

export class NoAudioError extends Error {}
export class AudioTooLongError extends Error {
  constructor() {
    super(`Audio longer than ${MAX_DECODED_AUDIO_SECONDS / 60} minutes can't be edited in the browser`);
  }
}

/**
 * Decodes the primary audio track of a media file into a single AudioBuffer.
 * Returns null when the file has no audio track.
 */
export async function decodeAudioFile(blob: Blob): Promise<AudioBuffer | null> {
  let viaMediabunny: AudioBuffer | null | undefined;
  try {
    viaMediabunny = await decodeWithMediabunny(blob);
  } catch (e) {
    if (e instanceof NoAudioError) return null;
    if (e instanceof AudioTooLongError) throw e;
    viaMediabunny = undefined; // fall through to the browser decoder
  }
  if (viaMediabunny !== undefined) return viaMediabunny;
  return decodeWithWebAudio(blob);
}

async function decodeWithMediabunny(blob: Blob): Promise<AudioBuffer | null | undefined> {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    if (!(await input.canRead())) return undefined;
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new NoAudioError('No audio track');
    if (!(await track.canDecode())) return undefined;
    const duration = await track.computeDuration();
    if (duration > MAX_DECODED_AUDIO_SECONDS) throw new AudioTooLongError();
    const sampleRate = await track.getSampleRate();
    const channels = Math.min(2, Math.max(1, await track.getNumberOfChannels()));
    const length = Math.max(1, Math.ceil(duration * sampleRate) + 1);
    const out = new AudioBuffer({ length, numberOfChannels: channels, sampleRate });
    const sink = new AudioBufferSink(track);
    let wrote = false;
    for await (const { buffer, timestamp } of sink.buffers()) {
      let offset = Math.round(timestamp * sampleRate);
      let skip = 0;
      if (offset < 0) {
        skip = -offset;
        offset = 0;
      }
      const n = Math.min(buffer.length - skip, length - offset);
      if (n <= 0) continue;
      for (let c = 0; c < channels; c++) {
        const srcChannel = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
        out.copyToChannel(srcChannel.subarray(skip, skip + n), c, offset);
      }
      wrote = true;
    }
    if (!wrote) return undefined;
    return out;
  } finally {
    input.dispose();
  }
}

async function decodeWithWebAudio(blob: Blob): Promise<AudioBuffer | null> {
  if (blob.size > 1024 * 1024 * 1024) throw new Error('File is too large to decode audio');
  const ctx = new OfflineAudioContext(2, 1, 48000);
  const data = await blob.arrayBuffer();
  try {
    const buf = await ctx.decodeAudioData(data);
    if (buf.duration > MAX_DECODED_AUDIO_SECONDS) throw new AudioTooLongError();
    return buf;
  } catch (e) {
    // Browsers reject files without an audio track; treat as "no audio".
    if (e instanceof DOMException) return null;
    throw e;
  }
}

/** Max-abs peaks at `rate` values per second, normalised to 0..1. */
export function computePeaks(buffer: AudioBuffer, rate = 100): Float32Array {
  const per = Math.max(1, Math.floor(buffer.sampleRate / rate));
  const n = Math.ceil(buffer.length / per);
  const peaks = new Float32Array(n);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  let max = 0;
  for (let i = 0; i < n; i++) {
    const from = i * per;
    const to = Math.min(buffer.length, from + per);
    let m = 0;
    for (const ch of channels) {
      for (let j = from; j < to; j++) {
        const v = ch[j] < 0 ? -ch[j] : ch[j];
        if (v > m) m = v;
      }
    }
    peaks[i] = m;
    if (m > max) max = m;
  }
  if (max > 0 && max < 1) {
    // Gentle normalisation so quiet files are still visible.
    const k = Math.min(4, 1 / max);
    for (let i = 0; i < n; i++) peaks[i] = Math.min(1, peaks[i] * k);
  }
  return peaks;
}
