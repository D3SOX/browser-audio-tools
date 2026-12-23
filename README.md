# Browser Audio Tools

**[Open the app](https://browser-audio-tools.d3sox.me)**

Client-side audio utilities built with Bun, Astro, and React. All processing runs locally in the browser via `ffmpeg.wasm` and `TagLib-Wasm`.

## Features

- Convert audio and video files, with optional loudness normalization and tag editing
- Trim audio with optional fades and silence removal
- Split a file by a tracklist, CUE sheet, chapters, silent parts, or at any position
- Merge several files into one, or into an M4B audiobook with chapters, without re-encoding if possible
- Edit tags and cover art of MP3, FLAC, M4A, M4B, OGG, and Opus files, one by one or as an album, without losing other data in them
- Add noise + concat
- Extract embedded cover art
- Generate waveform images as PNG or SVG
- Show the codec, bitrate, loudness, and spectrogram of a file
- Batch processing of several files at once, with ZIP output
- Add or remove ReplayGain tags
- Installable as an app that works offline and, with Chromium-based browsers, opens files from the file manager or from other Android apps

## Development

```bash
# 1) Install deps
bun install

# 2) Run the dev server
bun run dev

# 3) Build static assets
bun run build
```

`bun test` needs `ffmpeg` and `ffprobe` on your `PATH`. `bun run test:e2e` runs the production build with the real FFmpeg core and needs the browsers from `bunx playwright install`.

## License

[AGPL-3.0-or-later](./LICENSE). The build includes the FFmpeg core of [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), which is licensed under GPL-2.0-or-later, and [TagLib](https://taglib.org) from [TagLib-Wasm](https://github.com/CharlesWiltgen/TagLib-Wasm), which is licensed under LGPL-2.1-or-later.
