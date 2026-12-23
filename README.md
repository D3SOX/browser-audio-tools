# Browser Audio Tools

Client-side audio utilities built with Bun, Astro, and React. All processing runs locally in the browser via `ffmpeg.wasm`.

## Features

- Convert audio and video files, with optional loudness normalization and tag editing
- Trim audio with optional fades and silence removal
- Split a file by a tracklist, CUE sheet, chapters, silent parts, or at any position
- Merge several files into one, with optional chapters
- Edit tags and cover art of MP3, FLAC, M4A, M4B, OGG, and Opus files, one by one or as an album
- Add noise + concat
- Extract embedded cover art
- Generate waveform images as PNG or SVG
- Batch processing with ZIP output
- Add or remove ReplayGain tags
- Installable as an app that works offline and, with Chromium-based browsers, opens files from the file manager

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

[AGPL-3.0-or-later](./LICENSE). The build includes the FFmpeg core of [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), which is licensed under GPL-2.0-or-later.
