import {
  AudioLines,
  Blend,
  Film,
  Image as ImageIcon,
  LoaderCircle,
  Music,
  Plus,
  Smile,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  FILTER_PRESETS,
  MAX_TRANSITION,
  NO_TRANSITION,
  STICKERS,
  TEXT_PRESETS,
  TRANSITION_OPTIONS,
  type TextPreset,
} from '../constants';
import { ASSET_MIME, libraryDrag } from '../lib/dragState';
import { importFiles } from '../lib/importer';
import { clipsOnTrack, mainTrack } from '../lib/timeline';
import { formatDuration } from '../lib/util';
import { cssPreviewFilter } from '../render/effects';
import {
  addAssetToTimeline,
  addSticker,
  addTextClip,
  applyTransitionToAll,
  clipsUsingAsset,
  removeAsset,
  setLeftTab,
  setTransition,
  updateClip,
  useEditor,
  type LeftTab,
} from '../store/editor';
import type { Asset, AssetKind, TransitionType } from '../types';
import { isMediaVisualClip } from '../types';
import { Slider } from './controls';

const TABS: { id: LeftTab; label: string; icon: typeof Film }[] = [
  { id: 'media', label: 'Media', icon: Film },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'stickers', label: 'Stickers', icon: Smile },
  { id: 'transitions', label: 'Transitions', icon: Blend },
  { id: 'filters', label: 'Filters', icon: Sparkles },
];

export function LeftPanel() {
  const tab = useEditor((s) => s.leftTab);
  return (
    <aside className="left">
      <nav className="tab-rail" aria-label="Library">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setLeftTab(id)} aria-pressed={tab === id}>
            <Icon size={18} />
            {label}
          </button>
        ))}
      </nav>
      <div className="panel-body">
        {tab === 'media' && <MediaPanel />}
        {tab === 'text' && <TextPanel />}
        {tab === 'stickers' && <StickersPanel />}
        {tab === 'transitions' && <TransitionsPanel />}
        {tab === 'filters' && <FiltersPanel />}
      </div>
    </aside>
  );
}

// ---------- Media ----------

function MediaPanel() {
  const assets = useEditor((s) => s.assets);
  const [filter, setFilter] = useState<'all' | AssetKind>('all');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useMemo(
    () => Object.values(assets).filter((a) => !a.removed && (filter === 'all' || a.kind === filter)),
    [assets, filter],
  );
  const total = Object.values(assets).filter((a) => !a.removed).length;

  return (
    <>
      <div className="panel-title">
        <span>Media</span>
        <button className="btn small primary" onClick={() => input.current?.click()}>
          <Upload size={14} /> Import
        </button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        data-testid="file-input"
        accept="video/*,audio/*,image/*,.mkv,.mov,.m4a,.flac,.opus"
        onChange={(e) => {
          if (e.target.files) importFiles(Array.from(e.target.files));
          e.target.value = '';
        }}
      />
      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        // The window-level handler in App imports dropped files.
        onDrop={() => setOver(false)}
      >
        Drop videos, photos or music here
        <div className="hint">MP4, MOV, WebM, MP3, WAV, M4A, PNG, JPG…</div>
      </div>
      {total > 0 && (
        <div className="chips" role="tablist" aria-label="Filter media">
          {(['all', 'video', 'image', 'audio'] as const).map((k) => (
            <button key={k} className={`chip ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
              {k === 'all' ? 'All' : k === 'video' ? 'Videos' : k === 'image' ? 'Photos' : 'Audio'}
            </button>
          ))}
        </div>
      )}
      {list.length === 0 ? (
        <p className="hint">{total === 0 ? 'Import media to start editing. Everything stays on your device.' : 'Nothing here yet.'}</p>
      ) : (
        <div className="asset-grid">
          {list.map((a) => (
            <AssetCard key={a.id} asset={a} />
          ))}
        </div>
      )}
    </>
  );
}

function AssetCard({ asset }: { asset: Asset }) {
  const thumb = asset.thumbnails?.[0];
  const ready = asset.status === 'ready';
  const KindIcon = asset.kind === 'video' ? Film : asset.kind === 'image' ? ImageIcon : Music;
  const onRemove = () => {
    const used = clipsUsingAsset(asset.id).length;
    if (used > 0 && !window.confirm(`"${asset.name}" is used by ${used} clip${used > 1 ? 's' : ''} in the timeline. Remove it and its clips?`)) {
      return;
    }
    removeAsset(asset.id);
  };
  return (
    <div
      className="asset"
      data-testid="asset"
      data-asset-id={asset.id}
      draggable={ready}
      title={asset.name}
      onDragStart={(e) => {
        libraryDrag.assetId = asset.id;
        e.dataTransfer.setData(ASSET_MIME, asset.id);
        e.dataTransfer.setData('text/plain', asset.name);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDragEnd={() => {
        libraryDrag.assetId = null;
      }}
      onDoubleClick={() => ready && addAssetToTimeline(asset.id)}
    >
      <div className="asset-thumb">
        {thumb ? <img src={thumb} alt="" draggable={false} /> : asset.kind === 'audio' ? <AudioLines size={28} /> : <KindIcon size={26} />}
        <span className="asset-kind">
          <KindIcon size={13} />
        </span>
        {asset.kind !== 'image' && asset.duration > 0 && <span className="asset-badge">{formatDuration(asset.duration)}</span>}
        {asset.status === 'loading' && (
          <div className="asset-status">
            <LoaderCircle size={20} className="spin" />
          </div>
        )}
        {asset.status === 'error' && <div className="asset-status error">{asset.error ?? "Can't open this file"}</div>}
        <div className="asset-actions">
          <button title="Remove from project" aria-label={`Remove ${asset.name}`} onClick={onRemove}>
            <Trash2 size={14} />
          </button>
          {ready && (
            <button className="add" title="Add to timeline" aria-label={`Add ${asset.name} to timeline`} onClick={() => addAssetToTimeline(asset.id)}>
              <Plus size={16} />
            </button>
          )}
        </div>
      </div>
      <div className="asset-name">{asset.name}</div>
    </div>
  );
}

// ---------- Text & stickers ----------

function presetPreviewStyle(p: TextPreset): CSSProperties {
  const s = p.style;
  const stroke = s.strokeWidth ? Math.max(1, s.strokeWidth / 6) : 0;
  const shadows: string[] = [];
  if (stroke) {
    const c = s.strokeColor ?? '#000';
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1.4], [0, -1.4], [1.4, 0], [-1.4, 0]]) {
      shadows.push(`${x * stroke}px ${y * stroke}px 0 ${c}`);
    }
  }
  if ((s.shadowBlur ?? 12) > 0 && s.shadowColor) shadows.push(`0 0 ${(s.shadowBlur ?? 12) / 3}px ${s.shadowColor}`);
  return {
    fontFamily: `"${s.fontFamily ?? 'Inter'}", sans-serif`,
    fontWeight: s.fontWeight ?? 700,
    fontStyle: s.italic ? 'italic' : 'normal',
    fontSize: Math.min(22, Math.max(13, (s.fontSize ?? 96) / 5.5)),
    color: s.color ?? '#fff',
    letterSpacing: s.letterSpacing ? s.letterSpacing / 6 : 0,
    textShadow: shadows.join(', ') || undefined,
    background: s.bgOpacity ? s.bgColor : undefined,
    padding: s.bgOpacity ? '2px 6px' : undefined,
    borderRadius: s.bgOpacity ? 4 : undefined,
    marginBottom: 14,
  };
}

function TextPanel() {
  return (
    <>
      <div className="panel-title">
        <span>Text</span>
        <button className="btn small primary" onClick={() => addTextClip()}>
          <Plus size={14} /> Add text
        </button>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        Click a style to add it at the playhead.
      </p>
      <div className="preset-grid">
        {TEXT_PRESETS.map((p) => (
          <button key={p.id} className="preset" onClick={() => addTextClip(p)} title={`Add ${p.name} text`}>
            <span style={presetPreviewStyle(p)}>{p.text}</span>
            <span className="preset-label">{p.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function StickersPanel() {
  return (
    <>
      <div className="panel-title">
        <span>Stickers</span>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        Click to drop a sticker at the playhead. Move and resize it in the preview.
      </p>
      <div className="sticker-grid">
        {STICKERS.map((e) => (
          <button key={e} className="sticker" onClick={() => addSticker(e)} aria-label={`Add sticker ${e}`}>
            {e}
          </button>
        ))}
      </div>
    </>
  );
}

// ---------- Transitions ----------

function TransitionIcon({ type }: { type: TransitionType }) {
  const style: CSSProperties = {};
  switch (type) {
    case 'none':
      style.display = 'none';
      break;
    case 'dissolve':
      style.opacity = 0.5;
      break;
    case 'dip-black':
      style.background = '#000';
      style.opacity = 0.8;
      break;
    case 'dip-white':
      style.background = '#fff';
      style.opacity = 0.8;
      break;
    case 'slide-left':
    case 'wipe-left':
      style.left = '50%';
      break;
    case 'slide-right':
    case 'wipe-right':
      style.right = '50%';
      break;
    case 'slide-up':
      style.top = '50%';
      break;
    case 'slide-down':
      style.bottom = '50%';
      break;
    case 'zoom':
      style.inset = '25%';
      break;
    case 'blur':
      style.filter = 'blur(3px)';
      style.inset = '15%';
      break;
  }
  return (
    <span className="transition-icon">
      <i style={style} />
    </span>
  );
}

function TransitionsPanel() {
  const project = useEditor((s) => s.project);
  const selectedId = useEditor((s) => s.selectedClipId);
  const [duration, setDuration] = useState(0.5);
  const main = mainTrack(project);
  const mainClips = clipsOnTrack(project, main.id);
  const idx = mainClips.findIndex((c) => c.id === selectedId);
  const target = idx > 0 ? mainClips[idx] : null;
  const current = target && isMediaVisualClip(target) ? target.transitionIn : null;
  const effectiveDuration = current && current.type !== 'none' ? current.duration : duration;

  return (
    <>
      <div className="panel-title">
        <span>Transitions</span>
      </div>
      {!target ? (
        <p className="hint" style={{ marginTop: 0 }}>
          Select a clip on the main track (not the first one), or click the square between two clips, to choose the transition into it.
        </p>
      ) : (
        <p className="hint" style={{ marginTop: 0 }}>
          Transition between clip {idx} and clip {idx + 1} on the main track.
        </p>
      )}
      <div className="preset-grid">
        {TRANSITION_OPTIONS.map((o) => (
          <button
            key={o.type}
            className={`preset ${current?.type === o.type ? 'active' : ''}`}
            disabled={!target}
            onClick={() => target && setTransition(target.id, { type: o.type, duration: effectiveDuration })}
          >
            <TransitionIcon type={o.type} />
            <span className="preset-label">{o.label}</span>
          </button>
        ))}
      </div>
      <div style={{ marginTop: 14 }}>
        <Slider
          label="Duration"
          value={effectiveDuration}
          min={0.1}
          max={MAX_TRANSITION}
          step={0.05}
          suffix="s"
          onChange={(v) => {
            setDuration(v);
            if (target && current && current.type !== 'none') setTransition(target.id, { type: current.type, duration: v });
          }}
        />
        <button
          className="btn block"
          disabled={mainClips.length < 2 || !current || current.type === 'none'}
          onClick={() => current && applyTransitionToAll(current)}
        >
          Apply to all cuts
        </button>
        <button
          className="btn block ghost"
          style={{ marginTop: 6 }}
          disabled={mainClips.length < 2}
          onClick={() => applyTransitionToAll({ ...NO_TRANSITION })}
        >
          Remove all transitions
        </button>
      </div>
    </>
  );
}

// ---------- Filters ----------

function FiltersPanel() {
  const clip = useEditor((s) => (s.selectedClipId ? s.project.clips[s.selectedClipId] : undefined));
  const assets = useEditor((s) => s.assets);
  const target = clip && isMediaVisualClip(clip) ? clip : null;
  const thumb = target ? assets[target.assetId]?.thumbnails?.[0] : undefined;
  return (
    <>
      <div className="panel-title">
        <span>Filters</span>
      </div>
      {!target && (
        <p className="hint" style={{ marginTop: 0 }}>
          Select a video or photo clip in the timeline to apply a filter. Fine-tune it under Adjust in the right panel.
        </p>
      )}
      <div className="preset-grid">
        {FILTER_PRESETS.map((f) => (
          <button
            key={f.id}
            className={`preset ${target?.filter === f.id ? 'active' : ''}`}
            disabled={!target}
            style={{ padding: 0 }}
            onClick={() =>
              target &&
              updateClip(target.id, (c) => {
                if (c.type === 'video' || c.type === 'image') {
                  c.filter = f.id;
                  c.adjust = { ...f.adjust };
                }
              })
            }
          >
            {thumb ? (
              <img className="filter-thumb" src={thumb} alt="" style={{ filter: cssPreviewFilter(f.adjust) }} draggable={false} />
            ) : (
              <span
                className="filter-thumb"
                style={{ background: 'linear-gradient(135deg,#e8735a,#3b7dd8 60%,#5ad1a4)', filter: cssPreviewFilter(f.adjust) }}
              />
            )}
            <span className="preset-label">{f.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}
