import type { Adjustments, AnimationType, TransitionType, VisualClip } from '../types';
import { clamp } from '../lib/util';

// ---------- Filters ----------

export function cssFilter(adj: Adjustments, extraBlurPx = 0, outScale = 1): string {
  const parts: string[] = [];
  if (adj.brightness !== 0) parts.push(`brightness(${(1 + adj.brightness / 100).toFixed(3)})`);
  if (adj.contrast !== 0) parts.push(`contrast(${(1 + adj.contrast / 100).toFixed(3)})`);
  if (adj.saturation !== 0) parts.push(`saturate(${(1 + adj.saturation / 100).toFixed(3)})`);
  if (adj.hue !== 0) parts.push(`hue-rotate(${adj.hue.toFixed(1)}deg)`);
  if (adj.sepia !== 0) parts.push(`sepia(${(adj.sepia / 100).toFixed(3)})`);
  const blur = (adj.blur + extraBlurPx) * outScale;
  if (blur > 0.05) parts.push(`blur(${blur.toFixed(2)}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

/** CSS-only approximation used for library thumbnails / filter previews. */
export function cssPreviewFilter(adj: Adjustments): string {
  const base = cssFilter({ ...adj, blur: 0 });
  const temp = adj.temperature;
  const tempFilter = temp > 0 ? ` sepia(${(temp / 250).toFixed(3)})` : temp < 0 ? ` hue-rotate(${(temp / 6).toFixed(1)}deg)` : '';
  const f = (base === 'none' ? '' : base) + tempFilter;
  return f.trim() || 'none';
}

// ---------- Easing ----------

export const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
export const easeInOutCubic = (x: number) => {
  const t = clamp(x, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const easeOutBack = (x: number) => {
  const t = clamp(x, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

// ---------- In/out animations ----------

export interface AnimState {
  alpha: number;
  dx: number;
  dy: number;
  scale: number;
  rotate: number;
  /** Typewriter reveal fraction. */
  reveal: number;
}

function applyAnimation(s: AnimState, type: AnimationType, p: number, dir: 'in' | 'out', RW: number, RH: number) {
  // p: linear progress towards the resting state (1 = fully visible/at rest).
  const e = easeOutCubic(p);
  const inv = 1 - e;
  const sign = dir === 'in' ? 1 : -1;
  switch (type) {
    case 'none':
      return;
    case 'fade':
      s.alpha *= e;
      return;
    case 'slide-up':
      s.dy += sign * inv * 0.12 * RH;
      s.alpha *= e;
      return;
    case 'slide-down':
      s.dy -= sign * inv * 0.12 * RH;
      s.alpha *= e;
      return;
    case 'slide-left':
      s.dx += sign * inv * 0.12 * RW;
      s.alpha *= e;
      return;
    case 'slide-right':
      s.dx -= sign * inv * 0.12 * RW;
      s.alpha *= e;
      return;
    case 'zoom-in':
      s.scale *= dir === 'in' ? 0.6 + 0.4 * e : 1 + 0.4 * inv;
      s.alpha *= e;
      return;
    case 'zoom-out':
      s.scale *= dir === 'in' ? 1.4 - 0.4 * e : 0.6 + 0.4 * e;
      s.alpha *= e;
      return;
    case 'spin':
      s.rotate += (dir === 'in' ? -1 : 1) * inv * 180;
      s.scale *= 0.5 + 0.5 * e;
      s.alpha *= e;
      return;
    case 'pop':
      if (dir === 'in') {
        s.scale *= Math.max(0, easeOutBack(p));
        s.alpha *= clamp(p * 4, 0, 1);
      } else {
        s.scale *= e;
        s.alpha *= e;
      }
      return;
    case 'typewriter':
      s.reveal = Math.min(s.reveal, clamp(p, 0, 1));
      return;
  }
}

/** Effective in/out animation durations, clamped so they fit inside the clip. */
export function animationWindows(clip: VisualClip): { inDur: number; outDur: number } {
  const inDur = clip.animIn.type === 'none' ? 0 : clamp(clip.animIn.duration, 0, clip.duration);
  const outDur = clip.animOut.type === 'none' ? 0 : clamp(clip.animOut.duration, 0, clip.duration - inDur);
  return { inDur, outDur };
}

export function evalAnimation(clip: VisualClip, t: number, RW: number, RH: number): AnimState {
  const s: AnimState = { alpha: 1, dx: 0, dy: 0, scale: 1, rotate: 0, reveal: 1 };
  const local = t - clip.start;
  const { inDur, outDur } = animationWindows(clip);
  if (inDur > 0 && local < inDur) applyAnimation(s, clip.animIn.type, local / inDur, 'in', RW, RH);
  if (outDur > 0 && local > clip.duration - outDur) {
    applyAnimation(s, clip.animOut.type, (clip.duration - local) / outDur, 'out', RW, RH);
  }
  return s;
}

// ---------- Transitions (main track) ----------

export interface TransitionFx {
  alpha: number;
  dx: number;
  dy: number;
  scale: number;
  blur: number;
  clipRect?: { x: number; y: number; w: number; h: number };
}

export const NO_FX: TransitionFx = { alpha: 1, dx: 0, dy: 0, scale: 1, blur: 0 };

export function transitionFx(type: TransitionType, p: number, role: 'out' | 'in', RW: number, RH: number): TransitionFx {
  const fx: TransitionFx = { ...NO_FX };
  const e = easeInOutCubic(p);
  switch (type) {
    case 'none':
    case 'dissolve':
      if (role === 'in') fx.alpha = clamp(p, 0, 1);
      break;
    case 'dip-black':
    case 'dip-white':
      fx.alpha = role === 'out' ? (p < 0.5 ? 1 : 0) : p >= 0.5 ? 1 : 0;
      break;
    case 'slide-left':
      fx.dx = role === 'out' ? -e * RW : (1 - e) * RW;
      break;
    case 'slide-right':
      fx.dx = role === 'out' ? e * RW : -(1 - e) * RW;
      break;
    case 'slide-up':
      fx.dy = role === 'out' ? -e * RH : (1 - e) * RH;
      break;
    case 'slide-down':
      fx.dy = role === 'out' ? e * RH : -(1 - e) * RH;
      break;
    case 'wipe-left':
      if (role === 'in') fx.clipRect = { x: RW * (1 - e), y: 0, w: RW * e, h: RH };
      break;
    case 'wipe-right':
      if (role === 'in') fx.clipRect = { x: 0, y: 0, w: RW * e, h: RH };
      break;
    case 'zoom':
      if (role === 'out') fx.scale = 1 + 0.3 * e;
      else {
        fx.scale = 1.3 - 0.3 * e;
        fx.alpha = clamp(p, 0, 1);
      }
      break;
    case 'blur':
      if (role === 'out') fx.blur = 30 * clamp(p, 0, 1);
      else {
        fx.alpha = clamp(p, 0, 1);
        fx.blur = 30 * (1 - clamp(p, 0, 1));
      }
      break;
  }
  return fx;
}

/** Colour wash drawn over both clips (dip transitions). */
export function transitionWash(type: TransitionType, p: number): { color: string; alpha: number } | null {
  if (type !== 'dip-black' && type !== 'dip-white') return null;
  const alpha = 1 - Math.abs(2 * clamp(p, 0, 1) - 1);
  return { color: type === 'dip-black' ? '#000000' : '#ffffff', alpha };
}
