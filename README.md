# Cutroom

A CapCut-style video editor that runs entirely in the browser. Media never leaves your device: import, editing, preview and export all happen locally with WebCodecs, Canvas 2D and Web Audio.

## Run it

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/, deployable to any static host
npm run lint
```

Use a recent desktop Chrome or Edge (window at least 1024px wide). See [Browser support](#browser-support).

## Features

**Media**
- Import videos, photos and audio with the Import button or by dropping files anywhere on the window.
- Filmstrip thumbnails and audio waveforms. Phone videos with rotation metadata show upright.
- The first clip you add sets the canvas ratio (a portrait phone clip switches the canvas to 9:16).

**Timeline**
- Magnetic main track: clips stay packed, so deleting or trimming closes the gap.
- Unlimited overlay layers (video, photo, text, stickers) and audio tracks. Empty tracks are removed automatically.
- Drag clips to reorder or move them between tracks. Drop on the strip above the tracks to create a new layer.
- Trim handles, split at the playhead, ripple delete, duplicate, snapping to clip edges and the playhead, zoom (Ctrl/Cmd + scroll), undo/redo.
- Per-track hide and mute.

**Preview**
- Real-time compositing at the project ratio: 16:9, 9:16, 1:1, 4:5, 4:3, 3:4 or 21:9.
- Click a layer in the preview to select it. Drag to move it (snaps to the center), drag a corner to scale, drag the top handle to rotate.
- Background fill: solid color, or a blurred copy of the frame, like CapCut's blur fill for portrait videos.
- Full-screen preview.

**Effects**
- Text: 10 style presets, 7 bundled fonts, color, outline, shadow, background box, letter spacing and line height.
- Emoji stickers.
- In/out animations: fade, slide, zoom, spin, pop, and typewriter for text.
- 11 transitions between main-track clips (dissolve, dip to black, flash white, push, wipe, zoom, blur) with adjustable length and "apply to all cuts".
- 12 filter presets plus brightness, contrast, saturation, temperature, hue, fade, vignette and blur.
- Speed from 0.25× to 4×, volume up to 200%, audio fade in/out, and "Extract audio" to move a clip's sound to its own track.

**Export**
- MP4 (H.264 + AAC) or WebM (VP9 + Opus), 480p to 4K, 24–60 fps, three quality levels.
- Export renders each frame offline, so the file never drops frames. It uses the same renderer as the preview, so the file matches what you see.
- When the browser has no native AAC encoder (Chrome on Linux, for example), a WebAssembly AAC encoder loads on demand.

**Drafts**
- The project and its imported files are saved to IndexedDB automatically. Reloading the tab restores everything.
- "New" clears the draft.

## Keyboard shortcuts

| Action | Keys |
| --- | --- |
| Play / pause | Space |
| Split at playhead | Ctrl/Cmd + B, or S |
| Delete clip | Delete / Backspace |
| Duplicate clip | Ctrl/Cmd + D |
| Undo / redo | Ctrl/Cmd + Z / Ctrl/Cmd + Shift + Z |
| Step one frame / one second | ← → / Shift + ← → |
| Start / end | Home / End |
| Zoom timeline | Ctrl/Cmd + scroll |

## Browser support

Developed and tested in Chromium 159. Cutroom needs WebCodecs (Chrome/Edge 94+, Safari 16.4+, Firefox 130+) and Canvas 2D filters.

Firefox and Safari should work but were not tested. If a browser can't encode a format at the chosen resolution, the export dialog says so; try the other format or a lower resolution.

## Known limitations

- No AI features (auto captions, background removal, text-to-speech), no template, stock-media or music libraries, no keyframes, no reverse or freeze frame, no chroma key, no multi-select.
- Audio pitch follows playback speed, like speeding up tape.
- Audio longer than 30 minutes per file isn't decoded, so those clips play silently.
- The exported file is assembled in memory, so very long 4K exports need a lot of RAM.
- Desktop layout only.

## How it works

```
src/
  types.ts, constants.ts   data model (plain JSON, snapshotted for undo) and presets
  store/editor.ts          Zustand store: actions, undo/redo history, drag gestures
  lib/timeline.ts          pure timeline operations + normalizeProject, which enforces the
                           invariants (packed main track, no overlaps, media bounds)
  render/                  compositor shared by preview and export: layout, text, filters,
                           animations, transitions
  lib/playback.ts          preview engine: per-clip <video> elements synced to the audio clock
  lib/audioMix.ts          Web Audio scheduling shared by preview and export
  lib/exporter.ts          frame-accurate export (Mediabunny: WebCodecs decode + encode, muxing)
  lib/media.ts, importer.ts, audioDecode.ts   probing, thumbnails, waveforms, decoding
  lib/persistence.ts, db.ts                    IndexedDB drafts
  components/              React UI (top bar, library panels, preview, inspector, timeline, export)
```

## Third-party code

- [Mediabunny](https://mediabunny.dev) (MPL-2.0) for demuxing, decoding, encoding and muxing. `@mediabunny/aac-encoder` (MPL-2.0) bundles an LGPL build of FFmpeg's AAC encoder.
- Fonts from [Fontsource](https://fontsource.org), all under the SIL Open Font License: Inter, Anton, Bebas Neue, Pacifico, Playfair Display, Roboto Mono, Permanent Marker.
- React, Zustand, Immer, idb-keyval and Lucide icons (MIT/ISC).

Cutroom is an independent project and isn't affiliated with CapCut or ByteDance.
