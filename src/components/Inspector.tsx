import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  Italic,
  RotateCcw,
  Trash2,
  Unlink,
} from 'lucide-react';
import type { Draft } from 'immer';
import {
  ANIMATION_OPTIONS,
  ASPECT_ORDER,
  ASPECT_RATIOS,
  DEFAULT_TRANSFORM,
  FILTER_PRESETS,
  MAX_SPEED,
  MAX_VOLUME,
  MIN_SPEED,
  NEUTRAL_ADJUST,
} from '../constants';
import { FONT_OPTIONS, fontOption } from '../fonts';
import { formatDuration } from '../lib/util';
import {
  deleteSelected,
  duplicateSelected,
  extractAudio,
  setClipDuration,
  setSpeed,
  updateClip,
  updateSettings,
  useEditor,
} from '../store/editor';
import type { Adjustments, Animation, AnimationType, AudibleClip, Clip, TextClip, VisualClip } from '../types';
import { ColorRow, Section, Segmented, Slider } from './controls';

export function Inspector() {
  const clip = useEditor((s) => (s.selectedClipId ? s.project.clips[s.selectedClipId] : undefined));
  const asset = useEditor((s) => (clip && clip.type !== 'text' ? s.assets[clip.assetId] : undefined));

  if (!clip) return <ProjectInspector />;

  const title =
    clip.type === 'text' ? 'Text' : clip.type === 'audio' ? `Audio · ${asset?.name ?? ''}` : `${clip.type === 'video' ? 'Video' : 'Photo'} · ${asset?.name ?? ''}`;

  return (
    <aside className="inspector" aria-label="Properties">
      <div className="inspector-head">
        <h2 title={title}>{title}</h2>
        <button className="icon-btn sm" title="Duplicate (Ctrl+D)" aria-label="Duplicate clip" onClick={duplicateSelected}>
          <Copy size={15} />
        </button>
        <button className="icon-btn sm" title="Delete (Del)" aria-label="Delete clip" onClick={deleteSelected}>
          <Trash2 size={15} />
        </button>
      </div>
      <div className="section" style={{ paddingTop: 8, paddingBottom: 8 }}>
        <span className="hint">
          Starts at {formatDuration(clip.start)} · {formatDuration(clip.duration)} long
        </span>
      </div>
      {clip.type === 'text' && <TextSections clip={clip} />}
      {(clip.type === 'video' || clip.type === 'image') && <TransformSection clip={clip} />}
      {clip.type === 'image' && <DurationSection clip={clip} />}
      {(clip.type === 'video' || clip.type === 'audio') && <SpeedSection clip={clip} />}
      {(clip.type === 'audio' || (clip.type === 'video' && asset?.hasAudio)) && <AudioSection clip={clip} />}
      {(clip.type === 'video' || clip.type === 'image') && <AdjustSection clip={clip} />}
      {clip.type !== 'audio' && <AnimationSection clip={clip} />}
    </aside>
  );
}

const pct = (v: number) => Math.round(v * 100);
const fromPct = (v: number) => v / 100;

function TransformSection({ clip }: { clip: VisualClip }) {
  const id = clip.id;
  const tr = clip.transform;
  const set = (field: keyof typeof tr, v: number | boolean) =>
    updateClip(
      id,
      (c) => {
        if (c.type !== 'audio') (c.transform as unknown as Record<string, number | boolean>)[field] = v;
      },
      { coalesce: `${id}:tr:${field}` },
    );
  return (
    <Section
      title="Transform"
      action={
        <button
          className="icon-btn sm"
          title="Reset transform"
          aria-label="Reset transform"
          onClick={() =>
            updateClip(id, (c) => {
              if (c.type !== 'audio') c.transform = { ...DEFAULT_TRANSFORM };
            })
          }
        >
          <RotateCcw size={14} />
        </button>
      }
    >
      {clip.type !== 'text' && (
        <div className="row two">
          <span className="label">Fit</span>
          <Segmented
            label="Fit"
            value={clip.fit}
            options={[
              { value: 'contain', label: 'Fit', title: 'Show the whole frame' },
              { value: 'cover', label: 'Fill', title: 'Fill the canvas, cropping edges' },
            ]}
            onChange={(v) =>
              updateClip(id, (c) => {
                if (c.type === 'video' || c.type === 'image') c.fit = v;
              })
            }
          />
        </div>
      )}
      <Slider label="Scale" value={pct(tr.scale)} min={5} max={400} suffix="%" resetTo={100} onChange={(v) => set('scale', v / 100)} />
      <Slider label="Position X" value={Math.round(tr.x * 1000) / 10} min={-100} max={100} step={0.5} suffix="%" resetTo={0} onChange={(v) => set('x', v / 100)} />
      <Slider label="Position Y" value={Math.round(tr.y * 1000) / 10} min={-100} max={100} step={0.5} suffix="%" resetTo={0} onChange={(v) => set('y', v / 100)} />
      <Slider label="Rotate" value={tr.rotation} min={-180} max={180} suffix="°" resetTo={0} onChange={(v) => set('rotation', v)} />
      <Slider label="Opacity" value={pct(tr.opacity)} min={0} max={100} suffix="%" resetTo={100} onChange={(v) => set('opacity', fromPct(v))} />
      <div className="row two">
        <span className="label">Flip</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button className={`icon-btn ${tr.flipH ? 'active' : ''}`} title="Flip horizontally" aria-label="Flip horizontally" onClick={() => set('flipH', !tr.flipH)}>
            <FlipHorizontal2 size={16} />
          </button>
          <button className={`icon-btn ${tr.flipV ? 'active' : ''}`} title="Flip vertically" aria-label="Flip vertically" onClick={() => set('flipV', !tr.flipV)}>
            <FlipVertical2 size={16} />
          </button>
        </div>
      </div>
    </Section>
  );
}

function DurationSection({ clip }: { clip: Clip }) {
  return (
    <Section title="Duration">
      <Slider
        label="Length"
        value={Math.round(clip.duration * 100) / 100}
        min={0.1}
        max={Math.max(30, Math.ceil(clip.duration))}
        step={0.1}
        suffix="s"
        onChange={(v) => setClipDuration(clip.id, v)}
      />
    </Section>
  );
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 4];

function SpeedSection({ clip }: { clip: AudibleClip }) {
  return (
    <Section title="Speed">
      <div className="speed-presets">
        {SPEEDS.map((s) => (
          <button key={s} className={Math.abs(clip.speed - s) < 1e-6 ? 'active' : ''} onClick={() => setSpeed(clip.id, s)}>
            {s}×
          </button>
        ))}
      </div>
      <Slider
        label="Speed"
        value={Math.round(clip.speed * 100) / 100}
        min={MIN_SPEED}
        max={MAX_SPEED}
        step={0.05}
        suffix="×"
        resetTo={1}
        onChange={(v) => setSpeed(clip.id, v)}
      />
      <p className="hint" style={{ margin: 0 }}>
        Audio pitch follows the speed.
      </p>
    </Section>
  );
}

function AudioSection({ clip }: { clip: AudibleClip }) {
  const id = clip.id;
  const maxFade = Math.max(0, Math.round(clip.duration * 10) / 10);
  const setNum = (field: 'volume' | 'fadeIn' | 'fadeOut', v: number) =>
    updateClip(
      id,
      (c) => {
        if (c.type === 'video' || c.type === 'audio') c[field] = v;
      },
      { coalesce: `${id}:${field}` },
    );
  return (
    <Section
      title="Audio"
      action={
        clip.type === 'video' ? (
          <button className="btn small ghost" onClick={() => extractAudio(id)} title="Move this clip's sound to its own audio track">
            <Unlink size={13} /> Extract
          </button>
        ) : undefined
      }
    >
      <Slider label="Volume" value={pct(clip.volume)} min={0} max={MAX_VOLUME * 100} suffix="%" resetTo={100} onChange={(v) => setNum('volume', v / 100)} />
      <Slider label="Fade in" value={Math.min(clip.fadeIn, maxFade)} min={0} max={Math.min(10, maxFade)} step={0.1} suffix="s" resetTo={0} onChange={(v) => setNum('fadeIn', v)} />
      <Slider label="Fade out" value={Math.min(clip.fadeOut, maxFade)} min={0} max={Math.min(10, maxFade)} step={0.1} suffix="s" resetTo={0} onChange={(v) => setNum('fadeOut', v)} />
    </Section>
  );
}

const ADJUSTMENTS: { key: keyof Adjustments; label: string; min: number; max: number; step?: number }[] = [
  { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
  { key: 'hue', label: 'Hue', min: -180, max: 180 },
  { key: 'sepia', label: 'Fade', min: 0, max: 100 },
  { key: 'vignette', label: 'Vignette', min: 0, max: 100 },
  { key: 'blur', label: 'Blur', min: 0, max: 40, step: 0.5 },
];

function AdjustSection({ clip }: { clip: VisualClip & { adjust: Adjustments; filter: string } }) {
  const id = clip.id;
  const presetName = FILTER_PRESETS.find((f) => f.id === clip.filter)?.name;
  return (
    <Section
      title={presetName && clip.filter !== 'none' ? `Adjust · ${presetName}` : 'Adjust'}
      action={
        <button
          className="icon-btn sm"
          title="Reset adjustments"
          aria-label="Reset adjustments"
          onClick={() =>
            updateClip(id, (c) => {
              if (c.type === 'video' || c.type === 'image') {
                c.adjust = { ...NEUTRAL_ADJUST };
                c.filter = 'none';
              }
            })
          }
        >
          <RotateCcw size={14} />
        </button>
      }
    >
      {ADJUSTMENTS.map((a) => (
        <Slider
          key={a.key}
          label={a.label}
          value={clip.adjust[a.key]}
          min={a.min}
          max={a.max}
          step={a.step ?? 1}
          resetTo={0}
          onChange={(v) =>
            updateClip(
              id,
              (c) => {
                if (c.type === 'video' || c.type === 'image') c.adjust[a.key] = v;
              },
              { coalesce: `${id}:adj:${a.key}` },
            )
          }
        />
      ))}
    </Section>
  );
}

function AnimationRow({
  label,
  anim,
  isText,
  maxDuration,
  onChange,
  coalesce,
}: {
  label: string;
  anim: Animation;
  isText: boolean;
  maxDuration: number;
  onChange: (a: Animation, coalesce?: string) => void;
  coalesce: string;
}) {
  return (
    <>
      <div className="row two">
        <label>{label}</label>
        <select
          className="select"
          aria-label={`${label} animation`}
          value={anim.type}
          onChange={(e) => onChange({ ...anim, type: e.target.value as AnimationType })}
        >
          {ANIMATION_OPTIONS.filter((o) => isText || !o.textOnly).map((o) => (
            <option key={o.type} value={o.type}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {anim.type !== 'none' && (
        <Slider
          label="Duration"
          value={Math.min(anim.duration, maxDuration)}
          min={0.1}
          max={Math.max(0.1, Math.min(5, maxDuration))}
          step={0.05}
          suffix="s"
          onChange={(v) => onChange({ ...anim, duration: v }, coalesce)}
        />
      )}
    </>
  );
}

function AnimationSection({ clip }: { clip: VisualClip }) {
  const id = clip.id;
  const setAnim = (which: 'animIn' | 'animOut', a: Animation, coalesce?: string) =>
    updateClip(
      id,
      (c) => {
        if (c.type !== 'audio') c[which] = a;
      },
      { coalesce },
    );
  const maxDur = Math.round(clip.duration * 100) / 100;
  return (
    <Section title="Animation">
      <AnimationRow label="In" anim={clip.animIn} isText={clip.type === 'text'} maxDuration={maxDur} coalesce={`${id}:animIn`} onChange={(a, k) => setAnim('animIn', a, k)} />
      <AnimationRow label="Out" anim={clip.animOut} isText={clip.type === 'text'} maxDuration={maxDur} coalesce={`${id}:animOut`} onChange={(a, k) => setAnim('animOut', a, k)} />
    </Section>
  );
}

function TextSections({ clip }: { clip: TextClip }) {
  const id = clip.id;
  const st = clip.style;
  const font = fontOption(st.fontFamily);
  const setStyle = (recipe: (s: Draft<TextClip['style']>) => void, key?: string) =>
    updateClip(
      id,
      (c) => {
        if (c.type === 'text') recipe(c.style);
      },
      { coalesce: key ? `${id}:style:${key}` : undefined },
    );
  return (
    <>
      <Section title="Text">
        <textarea
          id="text-content"
          className="input"
          aria-label="Text content"
          value={clip.text}
          rows={3}
          onChange={(e) => {
            const v = e.target.value;
            updateClip(
              id,
              (c) => {
                if (c.type === 'text') c.text = v;
              },
              { coalesce: `${id}:text` },
            );
          }}
        />
      </Section>
      <Section title="Font">
        <div className="row two">
          <label>Family</label>
          <select
            className="select"
            aria-label="Font family"
            value={font.family}
            style={{ fontFamily: `"${font.family}"` }}
            onChange={(e) => {
              const next = fontOption(e.target.value);
              setStyle((s) => {
                s.fontFamily = next.family;
                if (!next.bold) s.fontWeight = 400;
                if (!next.italic) s.italic = false;
              });
            }}
          >
            {FONT_OPTIONS.map((f) => (
              <option key={f.family} value={f.family} style={{ fontFamily: `"${f.family}"` }}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
        <div className="row two">
          <span className="label">Style</span>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button
              className={`icon-btn ${st.fontWeight === 700 ? 'active' : ''}`}
              disabled={!font.bold}
              title="Bold"
              aria-label="Bold"
              aria-pressed={st.fontWeight === 700}
              onClick={() => setStyle((s) => void (s.fontWeight = s.fontWeight === 700 ? 400 : 700))}
            >
              <Bold size={15} />
            </button>
            <button
              className={`icon-btn ${st.italic ? 'active' : ''}`}
              disabled={!font.italic}
              title="Italic"
              aria-label="Italic"
              aria-pressed={st.italic}
              onClick={() => setStyle((s) => void (s.italic = !s.italic))}
            >
              <Italic size={15} />
            </button>
            <span style={{ width: 8 }} />
            <Segmented
              label="Alignment"
              value={st.align}
              options={[
                { value: 'left', label: <AlignLeft size={14} />, title: 'Align left' },
                { value: 'center', label: <AlignCenter size={14} />, title: 'Center' },
                { value: 'right', label: <AlignRight size={14} />, title: 'Align right' },
              ]}
              onChange={(v) => setStyle((s) => void (s.align = v))}
            />
          </div>
        </div>
        <Slider label="Size" value={st.fontSize} min={12} max={400} onChange={(v) => setStyle((s) => void (s.fontSize = v), 'fontSize')} />
        <ColorRow label="Color" value={st.color} onChange={(v) => setStyle((s) => void (s.color = v), 'color')} />
        <Slider label="Spacing" value={st.letterSpacing} min={-10} max={40} resetTo={0} onChange={(v) => setStyle((s) => void (s.letterSpacing = v), 'ls')} />
        <Slider
          label="Line height"
          value={st.lineHeight}
          min={0.7}
          max={2.5}
          step={0.05}
          resetTo={1.2}
          onChange={(v) => setStyle((s) => void (s.lineHeight = v), 'lh')}
        />
      </Section>
      <Section title="Outline">
        <Slider label="Width" value={st.strokeWidth} min={0} max={30} resetTo={0} onChange={(v) => setStyle((s) => void (s.strokeWidth = v), 'sw')} />
        <ColorRow label="Color" value={st.strokeColor} onChange={(v) => setStyle((s) => void (s.strokeColor = v), 'sc')} />
      </Section>
      <Section title="Shadow">
        <Slider label="Blur" value={st.shadowBlur} min={0} max={60} resetTo={0} onChange={(v) => setStyle((s) => void (s.shadowBlur = v), 'shb')} />
        <Slider label="Offset" value={st.shadowOffset} min={-30} max={30} resetTo={0} onChange={(v) => setStyle((s) => void (s.shadowOffset = v), 'sho')} />
        <ColorRow label="Color" value={st.shadowColor} onChange={(v) => setStyle((s) => void (s.shadowColor = v), 'shc')} />
      </Section>
      <Section title="Background">
        <Slider label="Opacity" value={pct(st.bgOpacity)} min={0} max={100} suffix="%" resetTo={0} onChange={(v) => setStyle((s) => void (s.bgOpacity = v / 100), 'bgo')} />
        <ColorRow label="Color" value={st.bgColor} onChange={(v) => setStyle((s) => void (s.bgColor = v), 'bgc')} />
        <Slider label="Padding" value={st.bgPadding} min={0} max={80} onChange={(v) => setStyle((s) => void (s.bgPadding = v), 'bgp')} />
        <Slider label="Corners" value={st.bgRadius} min={0} max={60} onChange={(v) => setStyle((s) => void (s.bgRadius = v), 'bgr')} />
      </Section>
      <TransformSection clip={clip} />
      <DurationSection clip={clip} />
    </>
  );
}

function ProjectInspector() {
  const settings = useEditor((s) => s.project.settings);
  const bg = settings.background;
  return (
    <aside className="inspector" aria-label="Project settings">
      <div className="inspector-head">
        <h2>Project</h2>
      </div>
      <Section title="Canvas ratio">
        <div className="aspect-grid">
          {ASPECT_ORDER.map((a) => {
            const { w, h } = ASPECT_RATIOS[a];
            const k = 22 / Math.max(w, h);
            return (
              <button
                key={a}
                className={`aspect-btn ${settings.aspect === a ? 'active' : ''}`}
                title={ASPECT_RATIOS[a].label}
                onClick={() =>
                  updateSettings((p) => {
                    p.settings.aspect = a;
                  })
                }
              >
                <span className="aspect-shape" style={{ width: w * k, height: h * k }} />
                {a}
              </button>
            );
          })}
        </div>
      </Section>
      <Section title="Background">
        <div className="row two">
          <span className="label">Fill</span>
          <Segmented
            label="Background fill"
            value={bg.mode}
            options={[
              { value: 'color', label: 'Color' },
              { value: 'blur', label: 'Blur' },
            ]}
            onChange={(v) =>
              updateSettings((p) => {
                p.settings.background.mode = v;
              })
            }
          />
        </div>
        {bg.mode === 'color' ? (
          <ColorRow
            label="Color"
            value={bg.color}
            onChange={(v) =>
              updateSettings((p) => {
                p.settings.background.color = v;
              }, 'bg-color')
            }
          />
        ) : (
          <Slider
            label="Blur"
            value={bg.blur}
            min={5}
            max={100}
            onChange={(v) =>
              updateSettings((p) => {
                p.settings.background.blur = v;
              }, 'bg-blur')
            }
          />
        )}
        <p className="hint" style={{ margin: 0 }}>
          Blur fills empty space around main-track clips with a blurred copy of the frame.
        </p>
      </Section>
      <Section title="Keyboard shortcuts">
        <div className="kbd-list">
          <span>Play / pause</span>
          <kbd>Space</kbd>
          <span>Split at playhead</span>
          <kbd>Ctrl B or S</kbd>
          <span>Delete clip</span>
          <kbd>Delete</kbd>
          <span>Duplicate clip</span>
          <kbd>Ctrl D</kbd>
          <span>Undo</span>
          <kbd>Ctrl Z</kbd>
          <span>Redo</span>
          <kbd>Ctrl Shift Z</kbd>
          <span>Step one frame</span>
          <kbd>Left / Right</kbd>
          <span>Step one second</span>
          <kbd>Shift Left / Right</kbd>
          <span>Zoom timeline</span>
          <kbd>Ctrl + scroll</kbd>
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>
          On a Mac, use Cmd instead of Ctrl.
        </p>
      </Section>
    </aside>
  );
}
