import type { TextClip, TextStyle } from '../types';

const EMOJI_FALLBACK = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

export function fontString(style: TextStyle, size = style.fontSize): string {
  return `${style.italic ? 'italic ' : ''}${style.fontWeight} ${size}px "${style.fontFamily}", system-ui, ${EMOJI_FALLBACK}`;
}

export interface TextLine {
  text: string;
  width: number;
}

export interface TextLayout {
  lines: TextLine[];
  lineHeight: number;
  /** Text block size at scale 1, in reference pixels (no padding). */
  width: number;
  height: number;
  /** Padding around the block (background box or stroke margin). */
  pad: number;
}

let measureCtx: CanvasRenderingContext2D | null = null;

export function getMeasureContext(): CanvasRenderingContext2D {
  if (!measureCtx) {
    const c = document.createElement('canvas');
    c.width = 4;
    c.height = 4;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    measureCtx = ctx;
  }
  return measureCtx;
}

const supportsLetterSpacing = (ctx: CanvasRenderingContext2D) => 'letterSpacing' in ctx;

export function applyTextFont(ctx: CanvasRenderingContext2D, style: TextStyle): void {
  ctx.font = fontString(style);
  if (supportsLetterSpacing(ctx)) ctx.letterSpacing = `${style.letterSpacing}px`;
}

export function textPadding(style: TextStyle): number {
  return style.bgOpacity > 0 ? style.bgPadding : Math.max(8, style.strokeWidth);
}

export function layoutText(clip: TextClip, ctx: CanvasRenderingContext2D = getMeasureContext()): TextLayout {
  const { style } = clip;
  ctx.save();
  applyTextFont(ctx, style);
  const spacing = supportsLetterSpacing(ctx) ? style.letterSpacing : 0;
  const raw = clip.text.length > 0 ? clip.text.split('\n') : [' '];
  const lines = raw.map((text) => {
    let width = ctx.measureText(text).width;
    // Canvas adds letter spacing after the last glyph too; don't count it.
    if (spacing !== 0 && text.length > 0) width -= spacing;
    return { text, width: Math.max(0, width) };
  });
  ctx.restore();
  const lineHeight = style.fontSize * style.lineHeight;
  const width = Math.max(style.fontSize * 0.5, ...lines.map((l) => l.width));
  const height = lineHeight * lines.length;
  return { lines, lineHeight, width, height, pad: textPadding(style) };
}

function splitGraphemes(text: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Seg) return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  return Array.from(text);
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/**
 * Draws the text block centred on the current origin. The caller sets up the
 * transform. `deviceScale` converts reference px to output px for properties the
 * canvas does not transform (shadows). `reveal` (0..1) drives the typewriter.
 */
export function drawTextBlock(
  ctx: CanvasRenderingContext2D,
  clip: TextClip,
  layout: TextLayout,
  deviceScale: number,
  reveal: number,
): void {
  const { style } = clip;
  const W = layout.width;
  const H = layout.height;

  if (style.bgOpacity > 0) {
    ctx.save();
    ctx.globalAlpha *= Math.min(1, style.bgOpacity);
    ctx.fillStyle = style.bgColor;
    roundedRect(ctx, -W / 2 - style.bgPadding, -H / 2 - style.bgPadding, W + style.bgPadding * 2, H + style.bgPadding * 2, style.bgRadius);
    ctx.fill();
    ctx.restore();
  }

  applyTextFont(ctx, style);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  // Typewriter: reveal the first N graphemes across all lines.
  let remaining = Infinity;
  if (reveal < 1) {
    const total = layout.lines.reduce((n, l) => n + splitGraphemes(l.text).length, 0);
    remaining = Math.floor(total * Math.max(0, reveal) + 1e-9);
  }

  const hasShadow = style.shadowBlur > 0 || style.shadowOffset !== 0;
  layout.lines.forEach((line, i) => {
    let text = line.text;
    if (remaining !== Infinity) {
      const g = splitGraphemes(text);
      text = g.slice(0, Math.max(0, remaining)).join('');
      remaining -= g.length;
    }
    if (!text) return;
    const x = style.align === 'left' ? -W / 2 : style.align === 'right' ? W / 2 - line.width : -line.width / 2;
    const y = -H / 2 + layout.lineHeight * (i + 0.5);

    const setShadow = (on: boolean) => {
      if (on && hasShadow) {
        ctx.shadowColor = style.shadowColor;
        ctx.shadowBlur = style.shadowBlur * deviceScale;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = style.shadowOffset * deviceScale;
      } else {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
    };

    if (style.strokeWidth > 0) {
      setShadow(true);
      ctx.strokeStyle = style.strokeColor;
      ctx.lineWidth = style.strokeWidth * 2;
      ctx.strokeText(text, x, y);
      setShadow(false);
    } else {
      setShadow(true);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(text, x, y);
    setShadow(false);
  });
}
