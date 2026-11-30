import { useEffect, useRef, useState } from 'react';
import { ExportDialog } from './components/ExportDialog';
import { Inspector } from './components/Inspector';
import { LeftPanel } from './components/LeftPanel';
import { Preview } from './components/Preview';
import { Timeline } from './components/timeline/Timeline';
import { Toasts } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { importFiles } from './lib/importer';
import { restoreDraft, startAutosave } from './lib/persistence';
import { engine } from './lib/playback';
import { projectDuration } from './lib/timeline';
import { clamp, isEditableTarget } from './lib/util';
import { deleteSelected, duplicateSelected, redo, select, splitAtPlayhead, undo, useEditor } from './store/editor';

const TIMELINE_KEY = 'cutroom:timeline-height';

function useShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const s = useEditor.getState();
      if (s.exportOpen || s.exporting) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const isRange = e.target instanceof HTMLInputElement && e.target.type === 'range';

      if (e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) engine.toggle();
        return;
      }
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if ((mod && key === 'b') || (!mod && !e.altKey && key === 's')) {
        e.preventDefault();
        splitAtPlayhead();
        return;
      }
      if (mod && key === 'd') {
        e.preventDefault();
        duplicateSelected();
        return;
      }
      if (key === 'delete' || key === 'backspace') {
        if (s.selectedClipId) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      if ((key === 'arrowleft' || key === 'arrowright') && !isRange && !mod) {
        e.preventDefault();
        const fps = s.project.settings.fps || 30;
        const step = e.shiftKey ? 1 : 1 / fps;
        const dir = key === 'arrowleft' ? -1 : 1;
        engine.seek(Math.max(0, Math.round((s.currentTime + dir * step) * fps) / fps));
        return;
      }
      if (key === 'home') {
        e.preventDefault();
        engine.seek(0);
        return;
      }
      if (key === 'end') {
        e.preventDefault();
        engine.seek(projectDuration(s.project));
        return;
      }
      if (key === 'escape') select(null);
    };
    // Space must not also "click" whichever button has focus.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && !isEditableTarget(e.target) && e.target instanceof HTMLElement && e.target.closest('button,[role="radio"]')) {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);
}

function useFileDrop(): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setActive(true);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setActive(false), 200);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setActive(false);
      if (useEditor.getState().exporting) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) importFiles(files);
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
      if (timer) clearTimeout(timer);
    };
  }, []);
  return active;
}

function useTimelineHeight() {
  const [height, setHeight] = useState(() => {
    const saved = Number(localStorage.getItem(TIMELINE_KEY));
    return Number.isFinite(saved) && saved >= 180 ? saved : 300;
  });
  const dragging = useRef(false);
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!dragging.current) return;
      setHeight(clamp(window.innerHeight - e.clientY - 3, 180, Math.max(200, window.innerHeight * 0.7)));
    };
    const onUp = () => {
      dragging.current = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);
  useEffect(() => {
    localStorage.setItem(TIMELINE_KEY, String(Math.round(height)));
  }, [height]);
  return {
    height,
    startDrag: (e: React.PointerEvent) => {
      e.preventDefault();
      dragging.current = true;
    },
  };
}

export default function App() {
  const hydrated = useEditor((s) => s.hydrated);
  const fileDrag = useFileDrop();
  const { height, startDrag } = useTimelineHeight();
  useShortcuts();

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void restoreDraft().then(() => {
      if (!cancelled) stop = startAutosave();
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  if (!hydrated) return <div className="loading-screen">Opening your draft…</div>;

  return (
    <div className="app" style={{ ['--timeline-height' as string]: `${height}px` }}>
      <TopBar />
      <div className="workspace">
        <LeftPanel />
        <Preview />
        <Inspector />
      </div>
      <div className="v-resizer" onPointerDown={startDrag} role="separator" aria-orientation="horizontal" aria-label="Resize timeline" />
      <Timeline />
      <ExportDialog />
      <Toasts />
      {fileDrag && (
        <div className="file-drop">
          <div>Drop files to import</div>
        </div>
      )}
    </div>
  );
}
