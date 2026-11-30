import { Check, Download, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { outputSize } from '../constants';
import { ExportCancelledError, exportProject, type ExportProgress, type ExportResult, type ExportSettings } from '../lib/exporter';
import { engine } from '../lib/playback';
import { projectDuration } from '../lib/timeline';
import { downloadBlob, errorMessage, formatBytes, formatTime } from '../lib/util';
import { setExporting, setExportOpen, useEditor } from '../store/editor';
import { Segmented } from './controls';

const RESOLUTIONS = [
  { value: 480, label: '480p' },
  { value: 720, label: '720p' },
  { value: 1080, label: '1080p' },
  { value: 1440, label: '2K' },
  { value: 2160, label: '4K' },
];
const FPS = [24, 25, 30, 50, 60];

type Phase =
  | { kind: 'idle' }
  | { kind: 'running'; progress: ExportProgress; startedAt: number }
  | { kind: 'done'; result: ExportResult; seconds: number }
  | { kind: 'error'; message: string };

export function ExportDialog() {
  const open = useEditor((s) => s.exportOpen);
  return open ? <ExportModal /> : null;
}

function ExportModal() {
  const aspect = useEditor((s) => s.project.settings.aspect);
  const projectFps = useEditor((s) => s.project.settings.fps);
  const duration = useEditor((s) => projectDuration(s.project));
  const [settings, setSettings] = useState<ExportSettings>({ shortSide: 1080, fps: projectFps, format: 'mp4', quality: 'high' });
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const abort = useRef<AbortController | null>(null);
  const [now, setNow] = useState(0);
  const { w, h } = outputSize(aspect, settings.shortSide);

  // Tick once a second so the time estimate updates between progress events.
  useEffect(() => {
    if (phase.kind !== 'running') return;
    const id = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(id);
  }, [phase.kind]);

  useEffect(() => () => abort.current?.abort(), []);

  const start = async () => {
    engine.pause();
    const ac = new AbortController();
    abort.current = ac;
    const startedAt = performance.now();
    setPhase({ kind: 'running', progress: { stage: 'preparing', progress: 0, at: startedAt }, startedAt });
    setExporting(true);
    try {
      const s = useEditor.getState();
      const result = await exportProject(
        s.project,
        s.assets,
        settings,
        (progress) => setPhase((p) => (p.kind === 'running' ? { ...p, progress } : p)),
        ac.signal,
      );
      if (ac.signal.aborted) throw new ExportCancelledError();
      downloadBlob(result.blob, result.filename);
      setPhase({ kind: 'done', result, seconds: (performance.now() - startedAt) / 1000 });
    } catch (e) {
      if (e instanceof ExportCancelledError || ac.signal.aborted) setPhase({ kind: 'idle' });
      else {
        console.error(e);
        setPhase({ kind: 'error', message: errorMessage(e) });
      }
    } finally {
      abort.current = null;
      setExporting(false);
    }
  };

  const close = () => {
    if (phase.kind === 'running') {
      if (!window.confirm('Cancel the export in progress?')) return;
      abort.current?.abort();
    }
    setExportOpen(false);
  };

  const running = phase.kind === 'running';
  let eta = '';
  if (phase.kind === 'running' && phase.progress.stage === 'rendering' && phase.progress.progress > 0.02) {
    const elapsed = (Math.max(now, phase.progress.at) - phase.startedAt) / 1000;
    if (elapsed > 0) eta = `${formatTime(Math.max(0, elapsed / phase.progress.progress - elapsed), false)} left`;
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Export video" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="modal">
        <div className="modal-head">
          <h2>Export video</h2>
          <button className="icon-btn" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="field">
            <label>Resolution</label>
            <Segmented
              label="Resolution"
              value={String(settings.shortSide)}
              options={RESOLUTIONS.map((r) => ({ value: String(r.value), label: r.label }))}
              onChange={(v) => setSettings({ ...settings, shortSide: Number(v) })}
            />
          </div>
          <div className="field">
            <label>Frame rate</label>
            <Segmented
              label="Frame rate"
              value={String(settings.fps)}
              options={FPS.map((f) => ({ value: String(f), label: `${f}` }))}
              onChange={(v) => setSettings({ ...settings, fps: Number(v) })}
            />
          </div>
          <div className="field">
            <label>Format</label>
            <Segmented
              label="Format"
              value={settings.format}
              options={[
                { value: 'mp4', label: 'MP4', title: 'H.264 video + AAC audio. Plays everywhere.' },
                { value: 'webm', label: 'WebM', title: 'VP9 video + Opus audio.' },
              ]}
              onChange={(v) => setSettings({ ...settings, format: v })}
            />
          </div>
          <div className="field">
            <label>Quality</label>
            <Segmented
              label="Quality"
              value={settings.quality}
              options={[
                { value: 'low', label: 'Smaller file' },
                { value: 'medium', label: 'Balanced' },
                { value: 'high', label: 'Best' },
              ]}
              onChange={(v) => setSettings({ ...settings, quality: v })}
            />
          </div>
          <div className="notice">
            {w}×{h} · {settings.fps} fps · {formatTime(duration)} · {settings.format === 'mp4' ? 'H.264 / AAC' : 'VP9 / Opus'}
          </div>

          {phase.kind === 'running' && (
            <div>
              <div className="progress" aria-label="Export progress" role="progressbar" aria-valuenow={Math.round(phase.progress.progress * 100)}>
                <div style={{ width: `${Math.round(phase.progress.progress * 100)}%` }} />
              </div>
              <div className="export-meta" style={{ marginTop: 6 }}>
                <span>
                  {phase.progress.stage === 'preparing'
                    ? 'Preparing…'
                    : phase.progress.stage === 'finalizing'
                      ? 'Finishing file…'
                      : `Rendering ${Math.round(phase.progress.progress * 100)}%`}
                </span>
                <span>{eta}</span>
              </div>
            </div>
          )}
          {phase.kind === 'done' && (
            <div className="notice success" data-testid="export-done">
              <Check size={14} style={{ verticalAlign: -2 }} /> Saved <b>{phase.result.filename}</b> ({formatBytes(phase.result.blob.size)}) in{' '}
              {phase.seconds.toFixed(1)}s. Check your downloads.
            </div>
          )}
          {phase.kind === 'error' && (
            <div className="notice error" data-testid="export-error">
              Export failed: {phase.message}
            </div>
          )}
        </div>
        <div className="modal-foot">
          {running ? (
            <button className="btn" onClick={() => abort.current?.abort()}>
              Cancel export
            </button>
          ) : phase.kind === 'done' ? (
            <>
              <button className="btn" onClick={() => downloadBlob(phase.result.blob, phase.result.filename)}>
                <Download size={15} /> Download again
              </button>
              <button className="btn primary" onClick={() => setExportOpen(false)}>
                Done
              </button>
            </>
          ) : (
            <>
              <button className="btn ghost" onClick={close}>
                Close
              </button>
              <button className="btn primary" onClick={() => void start()} disabled={duration <= 0} data-testid="start-export">
                {phase.kind === 'error' ? 'Try again' : 'Export'}
              </button>
            </>
          )}
          {running && (
            <button className="btn primary" disabled>
              <LoaderCircle size={15} className="spin" /> Exporting
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
