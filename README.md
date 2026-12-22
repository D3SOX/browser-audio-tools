# Browser Audio Tools

Client-side audio utilities built with Bun, Astro, and React. All processing runs locally in the browser via `ffmpeg.wasm`.

## Features

- Convert audio formats, with optional loudness normalization
- Trim audio with optional fades and silence removal
- Merge several files into one
- Edit tags and cover art of MP3, FLAC, M4A, OGG, and Opus files, one by one or as an album
- Retag WAV into MP3
- Add noise + concat
- Extract embedded cover art
- Generate waveform PNGs
- Batch processing with ZIP output
- Installable as an app that works offline

## Development

```bash
# 1) Install deps
bun install

# 2) Run the dev server
bun run dev

# 3) Build static assets
bun run build
```

`bun test` needs `ffmpeg` and `ffprobe` on your `PATH`.

## License

[AGPL-3.0-or-later](./LICENSE)
