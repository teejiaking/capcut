// Draws one frame of the project. The same code runs for the live preview and
// for export, so what you see is what you get.

import { refSize } from '../constants';
import { activeClipsOnTrack, clipEnd, visualTracksBottomUp, type AssetMap } from '../lib/timeline';
import { clamp } from '../lib/util';
import type { MediaVisualClip, Project, TextClip, VisualClip } from '../types';
import { cssFilter, evalAnimation, NO_FX, transitionFx, transitionWash, type TransitionFx } from './effects';
import { clipBox, type ClipBox } from './layout';
import { drawTextBlock } from './text';

export interface FrameProvider {
  /** Drawable frame for a video/image clip at timeline time `t`, or null if not ready yet. */
  frame(clip: MediaVisualClip, t: number): CanvasImageSource | null;
}

export interface RenderOptions {
  project: Project;
  assets: AssetMap;
  t: number;
  /** Canvas size in device pixels. */
  width: number;
  height: number;
  frames: FrameProvider;
  /** Draw a hatched placeholder for media that is still loading (preview only). */
  placeholders?: boolean;
}

type Ctx = CanvasRenderingContext2D;

function imageSize(src: CanvasImageSource): { w: number; h: number } {
  if (src instanceof HTMLVideoElement) return { w: src.videoWidth, h: src.videoHeight };
  if (src instanceof HTMLImageElement) return { w: src.naturalWidth, h: src.naturalHeight };
  if (typeof VideoFrame !== 'undefined' && src instanceof VideoFrame) return { w: src.displayWidth, h: src.displayHeight };
  const s = src as { width: number | SVGAnimatedLength; height: number | SVGAnimatedLength };
  const w = typeof s.width === 'number' ? s.width : s.width.baseVal.value;
  const h = typeof s.height === 'number' ? s.height : s.height.baseVal.value;
  return { w, h };
}

export function renderFrame(ctx: Ctx, o: RenderOptions): void {
  const { project, t } = o;
  const { w: RW, h: RH } = refSize(project.settings.aspect);
  const sx = o.width / RW;
  const sy = o.height / RH;
  const bg = project.settings.background;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.fillStyle = bg.mode === 'color' ? bg.color : '#000000';
  ctx.fillRect(0, 0, o.width, o.height);
  ctx.setTransform(sx, 0, 0, sy, 0, 0);

  const outScale = sx; // reference px -> device px, for effects the canvas doesn't transform

  for (const track of visualTracksBottomUp(project)) {
    if (track.hidden) continue;
    const active = activeClipsOnTrack(project, track.id, t) as VisualClip[];
    if (active.length === 0) continue;

    if (track.kind === 'main' && active.length >= 2) {
      // Transition overlap between two neighbours.
      const a = active[0] as MediaVisualClip;
      const b = active[1] as MediaVisualClip;
      const span = clipEnd(a) - b.start;
      const p = span > 0 ? clamp((t - b.start) / span, 0, 1) : 1;
      const type = b.type === 'video' || b.type === 'image' ? b.transitionIn.type : 'dissolve';
      drawVisual(ctx, o, a, RW, RH, outScale, transitionFx(type, p, 'out', RW, RH), true);
      drawVisual(ctx, o, b, RW, RH, outScale, transitionFx(type, p, 'in', RW, RH), true);
      for (const extra of active.slice(2)) drawVisual(ctx, o, extra, RW, RH, outScale, NO_FX, true);
      const wash = transitionWash(type, p);
      if (wash && wash.alpha > 0) {
        ctx.save();
        ctx.globalAlpha = wash.alpha;
        ctx.fillStyle = wash.color;
        ctx.fillRect(0, 0, RW, RH);
        ctx.restore();
      }
      continue;
    }
    for (const clip of active) drawVisual(ctx, o, clip, RW, RH, outScale, NO_FX, track.kind === 'main');
  }
  ctx.restore();
}

function drawVisual(
  ctx: Ctx,
  o: RenderOptions,
  clip: VisualClip,
  RW: number,
  RH: number,
  outScale: number,
  fx: TransitionFx,
  onMain: boolean,
) {
  const anim = evalAnimation(clip, o.t, RW, RH);
  const alpha = clamp(clip.transform.opacity * anim.alpha * fx.alpha, 0, 1);
  if (alpha <= 0.001) return;

  const asset = clip.type === 'text' ? undefined : o.assets[clip.assetId];
  const box = clipBox(clip, asset, RW, RH, ctx);
  const source = clip.type === 'text' ? null : o.frames.frame(clip, o.t);

  ctx.save();
  if (fx.clipRect) {
    ctx.beginPath();
    ctx.rect(fx.clipRect.x, fx.clipRect.y, fx.clipRect.w, fx.clipRect.h);
    ctx.clip();
  }

  if (onMain && clip.type !== 'text' && source && o.project.settings.background.mode === 'blur') {
    const color = cssFilter({ ...clip.adjust, blur: 0 });
    drawBlurredBackground(ctx, source, RW, RH, outScale, o.project.settings.background.blur, fx, alpha, color === 'none' ? '' : color);
  }

  ctx.translate(box.cx + anim.dx + fx.dx, box.cy + anim.dy + fx.dy);
  ctx.rotate(((box.rotation + anim.rotate) * Math.PI) / 180);
  const s = box.scale * anim.scale * fx.scale;
  ctx.globalAlpha = alpha;

  if (clip.type === 'text') {
    ctx.scale(s * (clip.transform.flipH ? -1 : 1), s * (clip.transform.flipV ? -1 : 1));
    drawText(ctx, clip, box, outScale * Math.abs(s), anim.reveal);
  } else {
    ctx.scale(s * (clip.transform.flipH ? -1 : 1), s * (clip.transform.flipV ? -1 : 1));
    drawMedia(ctx, clip, box, source, outScale, fx.blur, o.placeholders === true);
  }
  ctx.restore();
}

function drawBlurredBackground(
  ctx: Ctx,
  source: CanvasImageSource,
  RW: number,
  RH: number,
  outScale: number,
  blur: number,
  fx: TransitionFx,
  alpha: number,
  colorFilter: string,
) {
  const { w: iw, h: ih } = imageSize(source);
  if (!(iw > 0 && ih > 0)) return;
  // Cover the canvas, slightly oversized so the blur doesn't fade at the edges.
  const k = Math.max(RW / iw, RH / ih) * 1.12;
  const w = iw * k;
  const h = ih * k;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.filter = `${colorFilter} blur(${(blur * outScale).toFixed(2)}px) brightness(0.85)`.trim();
  ctx.drawImage(source, RW / 2 - w / 2 + fx.dx, RH / 2 - h / 2 + fx.dy, w, h);
  ctx.restore();
}

function drawMedia(
  ctx: Ctx,
  clip: MediaVisualClip,
  box: ClipBox,
  source: CanvasImageSource | null,
  outScale: number,
  extraBlur: number,
  placeholders: boolean,
) {
  const { w, h } = box;
  if (!source) {
    if (placeholders) {
      ctx.fillStyle = '#1f2430';
      ctx.fillRect(-w / 2, -h / 2, w, h);
    }
    return;
  }
  ctx.filter = cssFilter(clip.adjust, extraBlur, outScale);
  ctx.drawImage(source, -w / 2, -h / 2, w, h);
  ctx.filter = 'none';

  const temp = clip.adjust.temperature;
  if (temp !== 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    const a = (Math.min(100, Math.abs(temp)) / 100) * 0.65;
    ctx.fillStyle = temp > 0 ? `rgba(255,150,40,${a})` : `rgba(40,140,255,${a})`;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.restore();
  }

  const v = clip.adjust.vignette;
  if (v > 0) {
    const r = Math.hypot(w, h) / 2;
    const g = ctx.createRadialGradient(0, 0, r * 0.45, 0, 0, r);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${((Math.min(100, v) / 100) * 0.85).toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(-w / 2, -h / 2, w, h);
  }
}

function drawText(ctx: Ctx, clip: TextClip, box: ClipBox, deviceScale: number, reveal: number) {
  if (!box.text) return;
  drawTextBlock(ctx, clip, box.text, deviceScale, reveal);
}
