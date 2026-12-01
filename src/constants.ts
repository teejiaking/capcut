import type {
  Adjustments,
  Animation,
  AnimationType,
  AspectRatio,
  TextStyle,
  Transform,
  Transition,
  TransitionType,
} from './types';

/** All spatial values are expressed at a reference size whose short side is 1080px. */
export const REF_SHORT_SIDE = 1080;

export const ASPECT_RATIOS: Record<AspectRatio, { w: number; h: number; label: string }> = {
  '16:9': { w: 1920, h: 1080, label: 'Landscape · YouTube' },
  '9:16': { w: 1080, h: 1920, label: 'Portrait · TikTok, Reels, Shorts' },
  '1:1': { w: 1080, h: 1080, label: 'Square' },
  '4:5': { w: 1080, h: 1350, label: 'Portrait · Instagram feed' },
  '4:3': { w: 1440, h: 1080, label: 'Classic' },
  '3:4': { w: 1080, h: 1440, label: 'Classic portrait' },
  '21:9': { w: 2520, h: 1080, label: 'Cinematic' },
};

export const ASPECT_ORDER: AspectRatio[] = ['16:9', '9:16', '1:1', '4:5', '4:3', '3:4', '21:9'];

export function refSize(aspect: AspectRatio): { w: number; h: number } {
  const a = ASPECT_RATIOS[aspect];
  return { w: a.w, h: a.h };
}

/** Output size for a given short side, rounded to even numbers (required by H.264). */
export function outputSize(aspect: AspectRatio, shortSide: number): { w: number; h: number } {
  const { w, h } = refSize(aspect);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  if (w >= h) return { w: even((shortSide * w) / h), h: even(shortSide) };
  return { w: even(shortSide), h: even((shortSide * h) / w) };
}

export const MIN_CLIP_DURATION = 0.1;
export const DEFAULT_IMAGE_DURATION = 3;
export const DEFAULT_TEXT_DURATION = 3;
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
export const MAX_VOLUME = 2;
export const MAX_TRANSITION = 2;
export const TIME_EPS = 1e-6;

export const MIN_PX_PER_SEC = 2;
export const MAX_PX_PER_SEC = 400;
export const DEFAULT_PX_PER_SEC = 60;

export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
  flipH: false,
  flipV: false,
};

export const NEUTRAL_ADJUST: Adjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  hue: 0,
  sepia: 0,
  blur: 0,
  vignette: 0,
};

export const NO_ANIMATION: Animation = { type: 'none', duration: 0.5 };
export const NO_TRANSITION: Transition = { type: 'none', duration: 0.5 };

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Inter',
  fontSize: 96,
  fontWeight: 700,
  italic: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.2,
  letterSpacing: 0,
  strokeColor: '#000000',
  strokeWidth: 0,
  shadowColor: 'rgba(0,0,0,0.6)',
  shadowBlur: 12,
  shadowOffset: 4,
  bgColor: '#000000',
  bgOpacity: 0,
  bgPadding: 24,
  bgRadius: 16,
};

export interface FilterPreset {
  id: string;
  name: string;
  adjust: Adjustments;
}

const preset = (id: string, name: string, a: Partial<Adjustments>): FilterPreset => ({
  id,
  name,
  adjust: { ...NEUTRAL_ADJUST, ...a },
});

export const FILTER_PRESETS: FilterPreset[] = [
  preset('none', 'Original', {}),
  preset('vivid', 'Vivid', { contrast: 15, saturation: 40, brightness: 4 }),
  preset('warm', 'Warm', { temperature: 45, saturation: 10, brightness: 4 }),
  preset('cool', 'Cool', { temperature: -45, contrast: 6 }),
  preset('bw', 'B&W', { saturation: -100, contrast: 12 }),
  preset('vintage', 'Vintage', { sepia: 45, contrast: -10, saturation: -20, brightness: 6, vignette: 35 }),
  preset('dramatic', 'Dramatic', { contrast: 40, saturation: -12, brightness: -6, vignette: 45 }),
  preset('matte', 'Matte', { contrast: -22, brightness: 10, saturation: -18 }),
  preset('noir', 'Noir', { saturation: -100, contrast: 55, brightness: -8, vignette: 55 }),
  preset('sunset', 'Sunset', { temperature: 60, saturation: 22, contrast: 10, hue: -6 }),
  preset('teal', 'Teal & Orange', { temperature: 20, saturation: 25, contrast: 18, hue: -12 }),
  preset('dream', 'Dreamy', { brightness: 12, contrast: -12, saturation: 10, blur: 1.5, vignette: 20 }),
];

export const ANIMATION_OPTIONS: { type: AnimationType; label: string; textOnly?: boolean }[] = [
  { type: 'none', label: 'None' },
  { type: 'fade', label: 'Fade' },
  { type: 'slide-up', label: 'Slide up' },
  { type: 'slide-down', label: 'Slide down' },
  { type: 'slide-left', label: 'Slide left' },
  { type: 'slide-right', label: 'Slide right' },
  { type: 'zoom-in', label: 'Zoom in' },
  { type: 'zoom-out', label: 'Zoom out' },
  { type: 'spin', label: 'Spin' },
  { type: 'pop', label: 'Pop' },
  { type: 'typewriter', label: 'Typewriter', textOnly: true },
];

export const TRANSITION_OPTIONS: { type: TransitionType; label: string }[] = [
  { type: 'none', label: 'None' },
  { type: 'dissolve', label: 'Dissolve' },
  { type: 'dip-black', label: 'Dip to black' },
  { type: 'dip-white', label: 'Flash white' },
  { type: 'slide-left', label: 'Push left' },
  { type: 'slide-right', label: 'Push right' },
  { type: 'slide-up', label: 'Push up' },
  { type: 'slide-down', label: 'Push down' },
  { type: 'wipe-left', label: 'Wipe left' },
  { type: 'wipe-right', label: 'Wipe right' },
  { type: 'zoom', label: 'Zoom' },
  { type: 'blur', label: 'Blur' },
];

export interface TextPreset {
  id: string;
  name: string;
  text: string;
  style: Partial<TextStyle>;
}

export const TEXT_PRESETS: TextPreset[] = [
  { id: 'default', name: 'Default', text: 'Add text', style: {} },
  {
    id: 'caption',
    name: 'Caption',
    text: 'THIS IS SO GOOD',
    style: { fontFamily: 'Anton', fontWeight: 400, fontSize: 104, strokeColor: '#000000', strokeWidth: 10, shadowBlur: 0, shadowOffset: 0 },
  },
  {
    id: 'yellow',
    name: 'Highlight',
    text: 'Wait for it…',
    style: { fontFamily: 'Inter', fontWeight: 700, fontSize: 84, color: '#ffe14d', strokeColor: '#000000', strokeWidth: 8 },
  },
  {
    id: 'boxed',
    name: 'Boxed',
    text: 'Breaking news',
    style: { fontFamily: 'Inter', fontWeight: 700, fontSize: 72, color: '#111111', bgColor: '#ffffff', bgOpacity: 1, shadowBlur: 0, shadowOffset: 0 },
  },
  {
    id: 'title',
    name: 'Title',
    text: 'SUMMER TRIP',
    style: { fontFamily: 'Bebas Neue', fontWeight: 400, fontSize: 180, letterSpacing: 8, shadowBlur: 24 },
  },
  {
    id: 'script',
    name: 'Script',
    text: 'Good vibes',
    style: { fontFamily: 'Pacifico', fontWeight: 400, fontSize: 110, color: '#ffd1e8', shadowColor: 'rgba(255,64,160,0.85)', shadowBlur: 28, shadowOffset: 0 },
  },
  {
    id: 'serif',
    name: 'Elegant',
    text: 'Chapter One',
    style: { fontFamily: 'Playfair Display', fontWeight: 700, italic: true, fontSize: 110 },
  },
  {
    id: 'marker',
    name: 'Marker',
    text: 'so cool!!',
    style: { fontFamily: 'Permanent Marker', fontWeight: 400, fontSize: 110, color: '#7cf3ff', strokeColor: '#1b0f3a', strokeWidth: 8 },
  },
  {
    id: 'mono',
    name: 'Terminal',
    text: '> hello world_',
    style: { fontFamily: 'Roboto Mono', fontWeight: 700, fontSize: 64, color: '#3dff8f', bgColor: '#000000', bgOpacity: 0.75, shadowBlur: 0, shadowOffset: 0, align: 'left' },
  },
  {
    id: 'neon',
    name: 'Neon',
    text: 'NEON NIGHTS',
    style: { fontFamily: 'Bebas Neue', fontWeight: 400, fontSize: 150, color: '#ffffff', shadowColor: '#00e5ff', shadowBlur: 40, shadowOffset: 0, letterSpacing: 6 },
  },
];

export const STICKERS = [
  '😂', '😍', '🔥', '✨', '💯', '👀', '🎉', '❤️', '👍', '😎', '🥳', '😭',
  '🤯', '💀', '🙌', '⭐', '⚡', '🌈', '🎵', '📍', '✅', '❌', '➡️', '👇',
];
