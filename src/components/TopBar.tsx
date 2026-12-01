import { Download, FilePlus, Redo2, Scissors, Undo2 } from 'lucide-react';
import { engine } from '../lib/playback';
import { releaseAllMedia } from '../lib/media';
import { clearDraft } from '../lib/persistence';
import { projectDuration } from '../lib/timeline';
import { createEmptyProject, loadDocument, redo, setExportOpen, undo, updateSettings, useEditor } from '../store/editor';

export function TopBar() {
  const name = useEditor((s) => s.project.name);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const hasContent = useEditor((s) => projectDuration(s.project) > 0);
  const exporting = useEditor((s) => s.exporting);

  const newProject = async () => {
    const s = useEditor.getState();
    const empty = Object.keys(s.project.clips).length === 0 && Object.keys(s.assets).length === 0;
    if (!empty && !window.confirm('Start a new project? The current draft and its imported media will be removed from this browser.')) {
      return;
    }
    engine.releaseAll();
    releaseAllMedia();
    await clearDraft();
    loadDocument(createEmptyProject(), {});
  };

  return (
    <header className="topbar">
      <div className="brand" aria-label="Cutroom">
        <span className="brand-mark">
          <Scissors size={14} strokeWidth={2.6} />
        </span>
        Cutroom
      </div>
      <input
        className="project-name"
        aria-label="Project name"
        value={name}
        maxLength={120}
        onChange={(e) => {
          const v = e.target.value;
          updateSettings((p) => {
            p.name = v;
          }, 'project-name');
        }}
        onBlur={(e) => {
          if (!e.target.value.trim()) {
            updateSettings((p) => {
              p.name = 'Untitled project';
            });
          }
        }}
      />
      <button className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo || exporting} onClick={undo}>
        <Undo2 size={17} />
      </button>
      <button className="icon-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!canRedo || exporting} onClick={redo}>
        <Redo2 size={17} />
      </button>
      <div className="spacer" />
      <span className="save-state">Drafts save automatically in this browser</span>
      <button className="btn ghost" onClick={() => void newProject()} disabled={exporting}>
        <FilePlus size={15} /> New
      </button>
      <button className="btn primary" onClick={() => setExportOpen(true)} disabled={!hasContent || exporting}>
        <Download size={15} /> Export
      </button>
    </header>
  );
}
