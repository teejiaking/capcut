// Core data model for the editor. Everything inside `Project` is plain JSON so it
// can be snapshotted for undo/redo and persisted to IndexedDB as-is.

export type AssetKind = 'video' | 'audio' | 'image';

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  size: number;
  /** Source duration in seconds. Images have no intrinsic duration (0). */
  duration: number;
  /** Display dimensions (after rotation metadata). 0 for audio. */
  width: number;
  height: number;
  hasAudio: boolean;
  status: 'loading' | 'ready' | 'error';
  error?: string;
  /** Soft-deleted from the library. Kept in memory so undo can bring clips back. */
  removed?: boolean;
  // Runtime-only fields (never persisted):
  url?: string;
  thumbnails?: string[];
  waveform?: Float32Array;
  /** Peaks per second of source audio stored in `waveform`. */
  waveformRate?: number;
}

export type TrackKind = 'main' | 'overlay' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  muted: boolean;
  hidden: boolean;
}

export interface Transform {
  /** Center offset from the canvas center, as a fraction of canvas width. */
  x: number;
  /** Center offset from the canvas center, as a fraction of canvas height. */
  y: number;
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** 0..1 */
  opacity: number;
  flipH: boolean;
  flipV: boolean;
}

export interface Adjustments {
  /** -100..100, 0 = neutral */
  brightness: number;
  contrast: number;
  saturation: number;
  /** -100 (cool) .. 100 (warm) */
  temperature: number;
  /** -180..180 degrees */
  hue: number;
  /** 0..100 */
  sepia: number;
  /** 0..40 px at 1080p reference size */
  blur: number;
  /** 0..100 */
  vignette: number;
}

export type AnimationType =
  | 'none'
  | 'fade'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'zoom-in'
  | 'zoom-out'
  | 'spin'
  | 'pop'
  | 'typewriter';

export interface Animation {
  type: AnimationType;
  /** seconds */
  duration: number;
}

export type TransitionType =
  | 'none'
  | 'dissolve'
  | 'dip-black'
  | 'dip-white'
  | 'slide-left'
  | 'slide-right'
  | 'slide-up'
  | 'slide-down'
  | 'wipe-left'
  | 'wipe-right'
  | 'zoom'
  | 'blur';

export interface Transition {
  type: TransitionType;
  /** seconds; the two clips overlap by this amount on the main track */
  duration: number;
}

export type Fit = 'contain' | 'cover';

interface ClipBase {
  id: string;
  trackId: string;
  /** Timeline start, seconds. */
  start: number;
  /** Timeline duration, seconds. */
  duration: number;
}

interface VisualProps {
  transform: Transform;
  fit: Fit;
  filter: string;
  adjust: Adjustments;
  animIn: Animation;
  animOut: Animation;
}

interface AudioProps {
  /** 0..2 (200%) */
  volume: number;
  /** Audio fade-in, seconds. */
  fadeIn: number;
  /** Audio fade-out, seconds. */
  fadeOut: number;
}

interface SourceProps {
  assetId: string;
  /** Source time (seconds) shown at the clip's start. */
  inPoint: number;
  /** Playback rate. Timeline duration = source span / speed. */
  speed: number;
}

export interface VideoClip extends ClipBase, VisualProps, AudioProps, SourceProps {
  type: 'video';
  /** Transition from the previous clip on the main track. */
  transitionIn: Transition;
}

export interface ImageClip extends ClipBase, VisualProps {
  type: 'image';
  assetId: string;
  transitionIn: Transition;
}

export interface AudioClip extends ClipBase, AudioProps, SourceProps {
  type: 'audio';
}

export interface TextStyle {
  fontFamily: string;
  /** px at the 1080p reference size */
  fontSize: number;
  fontWeight: 400 | 700;
  italic: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  letterSpacing: number;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffset: number;
  bgColor: string;
  /** 0..1; 0 disables the background box */
  bgOpacity: number;
  bgPadding: number;
  bgRadius: number;
}

export interface TextClip extends ClipBase {
  type: 'text';
  text: string;
  style: TextStyle;
  transform: Transform;
  animIn: Animation;
  animOut: Animation;
}

export type Clip = VideoClip | ImageClip | AudioClip | TextClip;
export type VisualClip = VideoClip | ImageClip | TextClip;
export type MediaVisualClip = VideoClip | ImageClip;
export type SourcedClip = VideoClip | AudioClip;
export type AudibleClip = VideoClip | AudioClip;

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:5' | '4:3' | '3:4' | '21:9';

export interface ProjectSettings {
  aspect: AspectRatio;
  background: {
    mode: 'color' | 'blur';
    color: string;
    /** Blur radius (reference px) for the blurred-fill background. */
    blur: number;
  };
  fps: number;
}

export interface Project {
  id: string;
  name: string;
  settings: ProjectSettings;
  /** Top-to-bottom display order: overlay tracks, then the main track, then audio tracks. */
  tracks: Track[];
  clips: Record<string, Clip>;
}

export function isVisualClip(c: Clip): c is VisualClip {
  return c.type !== 'audio';
}

export function isMediaVisualClip(c: Clip): c is MediaVisualClip {
  return c.type === 'video' || c.type === 'image';
}

export function isSourcedClip(c: Clip): c is SourcedClip {
  return c.type === 'video' || c.type === 'audio';
}

export function isAudibleClip(c: Clip): c is AudibleClip {
  return c.type === 'video' || c.type === 'audio';
}
