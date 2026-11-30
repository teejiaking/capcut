import { patchAsset, putAsset, toast, useEditor } from '../store/editor';
import type { AssetKind } from '../types';
import { saveMediaBlob } from './db';
import { decodeAssetAudio, detectKind, generateThumbnails, probeMedia, registerMedia, waveformFor } from './media';
import { errorMessage, uid } from './util';

/** Runs async jobs with bounded concurrency. */
function createQueue(concurrency: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    if (running >= concurrency) return;
    const job = waiting.shift();
    if (!job) return;
    running++;
    job();
  };
  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        fn()
          .then(resolve, reject)
          .finally(() => {
            running--;
            next();
          });
      });
      next();
    });
}

const probeQueue = createQueue(3);
const thumbQueue = createQueue(1);
const audioQueue = createQueue(2);

export function importFiles(files: Iterable<File>): string[] {
  const ids: string[] = [];
  for (const file of files) {
    const kind = detectKind(file);
    if (!kind) {
      toast(`"${file.name}" isn't a supported video, audio or image file`, 'error');
      continue;
    }
    const id = uid('a_');
    const entry = registerMedia(id, file);
    putAsset({
      id,
      name: file.name,
      kind,
      mimeType: file.type,
      size: file.size,
      duration: 0,
      width: 0,
      height: 0,
      hasAudio: false,
      status: 'loading',
      url: entry.url,
    });
    void saveMediaBlob(id, file);
    void processAsset(id, kind);
    ids.push(id);
  }
  return ids;
}

/** Probes the media, then generates thumbnails and decodes audio in the background. */
export async function processAsset(id: string, kind: AssetKind): Promise<void> {
  try {
    const result = await probeQueue(() => probeMedia(id, kind));
    patchAsset(id, { ...result, status: 'ready', error: undefined });
  } catch (e) {
    const name = useEditor.getState().assets[id]?.name ?? 'file';
    patchAsset(id, { status: 'error', error: errorMessage(e) });
    toast(`Couldn't import "${name}": ${errorMessage(e)}`, 'error');
    return;
  }
  const asset = useEditor.getState().assets[id];
  if (!asset) return;

  if (asset.kind !== 'audio') {
    void thumbQueue(() =>
      generateThumbnails(id, asset.kind, asset.duration, (thumbs) => patchAsset(id, { thumbnails: thumbs })),
    )
      .then((thumbs) => patchAsset(id, { thumbnails: thumbs }))
      .catch(() => {
        /* thumbnails are cosmetic */
      });
  }

  if (asset.kind !== 'image' && asset.hasAudio) {
    void audioQueue(() => decodeAssetAudio(id))
      .then((buf) => {
        if (!buf) {
          patchAsset(id, { hasAudio: false });
          return;
        }
        const { peaks, rate } = waveformFor(buf);
        patchAsset(id, { waveform: peaks, waveformRate: rate });
      })
      .catch((e: unknown) => {
        patchAsset(id, { hasAudio: false });
        toast(`Couldn't read the audio of "${asset.name}": ${errorMessage(e)}`, 'error');
      });
  }
}
