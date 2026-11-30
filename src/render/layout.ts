import type { Asset, VisualClip } from '../types';
import { layoutText, type TextLayout } from './text';

export interface ClipBox {
  /** Centre in reference pixels. */
  cx: number;
  cy: number;
  /** Unscaled size in reference pixels (multiply by `scale` for on-screen size). */
  w: number;
  h: number;
  scale: number;
  /** Degrees clockwise. */
  rotation: number;
  text?: TextLayout;
}

export function mediaBaseSize(
  fit: 'contain' | 'cover',
  srcW: number,
  srcH: number,
  RW: number,
  RH: number,
): { w: number; h: number } {
  const sw = srcW > 0 ? srcW : 16;
  const sh = srcH > 0 ? srcH : 9;
  const k = fit === 'contain' ? Math.min(RW / sw, RH / sh) : Math.max(RW / sw, RH / sh);
  return { w: sw * k, h: sh * k };
}

export function clipBox(
  clip: VisualClip,
  asset: Asset | undefined,
  RW: number,
  RH: number,
  measure?: CanvasRenderingContext2D,
): ClipBox {
  const tr = clip.transform;
  const cx = RW / 2 + tr.x * RW;
  const cy = RH / 2 + tr.y * RH;
  if (clip.type === 'text') {
    const text = layoutText(clip, measure);
    return {
      cx,
      cy,
      w: text.width + text.pad * 2,
      h: text.height + text.pad * 2,
      scale: tr.scale,
      rotation: tr.rotation,
      text,
    };
  }
  const { w, h } = mediaBaseSize(clip.fit, asset?.width ?? 0, asset?.height ?? 0, RW, RH);
  return { cx, cy, w, h, scale: tr.scale, rotation: tr.rotation };
}

/** True if reference-space point (px, py) lies inside the (rotated, scaled) box. */
export function boxContains(box: ClipBox, px: number, py: number): boolean {
  const rad = (-box.rotation * Math.PI) / 180;
  const dx = px - box.cx;
  const dy = py - box.cy;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(lx) <= (box.w * box.scale) / 2 && Math.abs(ly) <= (box.h * box.scale) / 2;
}
