import type WaveSurfer from 'wavesurfer.js';
import { convertAudio } from '../api';
import { DEFAULT_BITRATE } from '../types';

function load(ws: WaveSurfer, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // Media errors (e.g. unsupported files) only emit "error"; load() never
    // settles.
    const unsubscribe = ws.on('error', reject);
    ws.load(url).then(resolve, reject).finally(unsubscribe);
  });
}

/**
 * Load a file into WaveSurfer. Files the browser can't decode, such as AIFF in
 * most of them, are converted to WAV first. Returns a cleanup function.
 */
export function loadWaveform(
  ws: WaveSurfer,
  file: File,
  onError: (message: string) => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let url = URL.createObjectURL(file);

  (async () => {
    try {
      await load(ws, url);
    } catch (error) {
      if (signal.aborted) return;
      console.info('Converting the file to WAV, the browser failed:', error);
      const { blob } = await convertAudio(
        file,
        {
          format: 'wav',
          bitrate: DEFAULT_BITRATE,
          sampleRate: null,
          channels: 'auto',
          loudness: null,
        },
        { signal },
      );
      if (signal.aborted) return;
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      await load(ws, url);
    }
  })().catch((error) => {
    // Errors after destroy() (switching files) are expected.
    if (signal.aborted) return;
    console.error('Failed to load waveform:', error);
    onError('Could not load this file. It may be damaged or have no audio.');
  });

  return () => {
    controller.abort();
    URL.revokeObjectURL(url);
  };
}
