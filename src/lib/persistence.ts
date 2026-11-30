// Draft autosave: the project JSON and every imported file live in IndexedDB,
// so a reload (or crash) restores the editor exactly as it was.

import { clear, del, get, set } from 'idb-keyval';
import { loadDocument, setHydrated, useEditor } from '../store/editor';
import type { Asset, Clip, Project } from '../types';
import { db, DRAFT_KEY, mediaKey, warnStorage } from './db';
import { processAsset } from './importer';
import { registerMedia } from './media';

type SavedAsset = Pick<
  Asset,
  'id' | 'name' | 'kind' | 'mimeType' | 'size' | 'duration' | 'width' | 'height' | 'hasAudio' | 'removed'
>;

interface SavedDraft {
  version: 1;
  savedAt: number;
  project: Project;
  assets: SavedAsset[];
}

function snapshotAssets(assets: Record<string, Asset>): SavedAsset[] {
  return Object.values(assets).map((a) => ({
    id: a.id,
    name: a.name,
    kind: a.kind,
    mimeType: a.mimeType,
    size: a.size,
    duration: a.duration,
    width: a.width,
    height: a.height,
    hasAudio: a.hasAudio,
    removed: a.removed,
  }));
}

let lastSaved = '';
let timer: ReturnType<typeof setTimeout> | null = null;

async function saveNow() {
  timer = null;
  const s = useEditor.getState();
  if (!s.hydrated) return;
  const assets = snapshotAssets(s.assets);
  const key = JSON.stringify([s.project, assets]);
  if (key === lastSaved) return;
  const draft: SavedDraft = { version: 1, savedAt: Date.now(), project: s.project, assets };
  try {
    await set(DRAFT_KEY, draft, db);
    lastSaved = key;
  } catch (e) {
    warnStorage(e);
  }
}

export function startAutosave(): () => void {
  const unsub = useEditor.subscribe((s, prev) => {
    if (s.project === prev.project && s.assets === prev.assets) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void saveNow(), 600);
  });
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      void saveNow();
    }
  };
  window.addEventListener('pagehide', flush);
  return () => {
    unsub();
    window.removeEventListener('pagehide', flush);
  };
}

function referencedAssetIds(project: Project): Set<string> {
  const ids = new Set<string>();
  for (const c of Object.values(project.clips) as Clip[]) if (c.type !== 'text') ids.add(c.assetId);
  return ids;
}

export async function restoreDraft(): Promise<void> {
  try {
    const draft = await get<SavedDraft>(DRAFT_KEY, db);
    if (!draft || draft.version !== 1 || !draft.project?.tracks) return;
    const used = referencedAssetIds(draft.project);
    const assets: Record<string, Asset> = {};
    const toProcess: Asset[] = [];
    for (const saved of draft.assets) {
      if (saved.removed && !used.has(saved.id)) {
        void del(mediaKey(saved.id), db).catch(() => undefined);
        continue;
      }
      const blob = await get<Blob>(mediaKey(saved.id), db);
      if (!blob) {
        assets[saved.id] = { ...saved, status: 'error', error: 'The media file is missing. Import it again.' };
        continue;
      }
      const entry = registerMedia(saved.id, blob);
      const asset: Asset = { ...saved, removed: false, status: 'loading', url: entry.url };
      assets[saved.id] = asset;
      toProcess.push(asset);
    }
    loadDocument(draft.project, assets);
    lastSaved = JSON.stringify([useEditor.getState().project, snapshotAssets(useEditor.getState().assets)]);
    for (const a of toProcess) void processAsset(a.id, a.kind);
  } catch (e) {
    console.warn('Could not restore the saved draft', e);
  } finally {
    setHydrated();
  }
}

export async function clearDraft(): Promise<void> {
  lastSaved = '';
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  try {
    await clear(db);
  } catch (e) {
    console.warn('Could not clear the saved draft', e);
  }
}
