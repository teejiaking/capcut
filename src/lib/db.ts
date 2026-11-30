import { createStore, set } from 'idb-keyval';
import { toast } from '../store/editor';

export const db = createStore('cutroom', 'drafts');
export const DRAFT_KEY = 'draft';
export const mediaKey = (id: string): string => `media:${id}`;

let warned = false;

export function warnStorage(e: unknown): void {
  if (warned) return;
  warned = true;
  console.warn('Draft storage failed', e);
  toast("Your browser didn't allow saving this draft locally. Export your video before closing the tab.", 'error');
}

export async function saveMediaBlob(id: string, blob: Blob): Promise<void> {
  try {
    await set(mediaKey(id), blob, db);
  } catch (e) {
    warnStorage(e);
  }
}
