import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.js';
import { loadWaveform } from '../utils/loadWaveform';

export type Regions = InstanceType<typeof RegionsPlugin>;

type WaveformOptions = {
  onReady?: (regions: Regions, duration: number) => void;
  /** Volume between 0 and 1 at a time, to preview fades. */
  getGain?: (time: number) => number;
  /** Actions for keys, besides the ones for playback and zoom. */
  shortcuts?: Record<string, () => void>;
};

const MAX_PIXELS_PER_SECOND = 1000;
// Browsers limit the size of elements.
const MAX_WAVEFORM_WIDTH = 10_000_000;
const ZOOM_STEP = 10;

/** An interactive waveform of a file with playback, zoom, and regions. */
export function useWaveform(file: File | null, options: WaveformOptions) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wavesurferRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<Regions | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [volume, setVolume] = useState(1);
  const [zoom, setZoom] = useState(0);

  // Lets the listeners below use the latest values.
  const latestRef = useRef({ ...options, volume });
  useEffect(() => {
    latestRef.current = { ...options, volume };
  });

  useEffect(() => {
    if (!file || !containerRef.current) return;

    setIsLoading(true);
    setLoadError(null);
    setDuration(0);
    setCurrentTime(0);
    setZoom(0);

    const regions = RegionsPlugin.create();
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: '#818cf8',
      progressColor: '#4f46e5',
      cursorColor: '#FFD600',
      cursorWidth: 2,
      height: 128,
      normalize: true,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      plugins: [regions],
    });
    wavesurferRef.current = ws;
    regionsRef.current = regions;

    ws.on('ready', () => {
      setIsLoading(false);
      setDuration(ws.getDuration());
      latestRef.current.onReady?.(regions, ws.getDuration());
    });
    ws.on('timeupdate', (time) => {
      setCurrentTime(time);
      const { volume, getGain } = latestRef.current;
      ws.setVolume(volume * (getGain?.(time) ?? 1));
    });
    ws.on('play', () => setIsPlaying(true));
    ws.on('pause', () => setIsPlaying(false));
    ws.on('finish', () => setIsPlaying(false));

    const stopLoading = loadWaveform(ws, file, (message) => {
      setIsLoading(false);
      setLoadError(message);
    });

    return () => {
      stopLoading();
      ws.destroy();
      wavesurferRef.current = null;
      regionsRef.current = null;
      setIsPlaying(false);
    };
  }, [file]);

  const changeVolume = (nextVolume: number) => {
    setVolume(nextVolume);
    wavesurferRef.current?.setVolume(nextVolume);
  };

  /** Zoom between 0 (the whole file) and 100. */
  const changeZoom = (nextZoom: number) => {
    const width = containerRef.current?.clientWidth;
    if (!width || !duration) return;
    const clamped = Math.max(0, Math.min(100, nextZoom));
    const min = width / duration;
    const max = Math.max(
      min,
      Math.min(MAX_PIXELS_PER_SECOND, MAX_WAVEFORM_WIDTH / duration),
    );
    setZoom(clamped);
    // Exponential, so every step feels the same.
    wavesurferRef.current?.zoom(
      clamped === 0 ? 0 : min * (max / min) ** (clamped / 100),
    );
  };

  const playPause = () => wavesurferRef.current?.playPause();
  const play = (start: number, end: number) =>
    wavesurferRef.current?.play(start, end);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const ws = wavesurferRef.current;
      if (!ws || !duration || !containerRef.current?.checkVisibility()) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // The focused element may use the key itself.
      const keyUsers =
        event.key === ' '
          ? 'input, textarea, audio, [popover], button, a, summary'
          : 'input, textarea, audio, [popover]';
      if (event.target instanceof Element && event.target.closest(keyUsers)) {
        return;
      }
      const skip = (seconds: number) =>
        ws.setTime(
          Math.max(0, Math.min(duration, ws.getCurrentTime() + seconds)),
        );
      const step = event.shiftKey ? 0.1 : 1;
      const shortcuts: Record<string, () => void> = {
        ' ': playPause,
        arrowleft: () => skip(-step),
        arrowright: () => skip(step),
        '+': () => changeZoom(zoom + ZOOM_STEP),
        '-': () => changeZoom(zoom - ZOOM_STEP),
        ...options.shortcuts,
      };
      const action = shortcuts[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  return {
    containerRef,
    regionsRef,
    isPlaying,
    duration,
    currentTime,
    isLoading,
    loadError,
    volume,
    changeVolume,
    zoom,
    changeZoom,
    play,
    playPause,
  };
}

export type Waveform = ReturnType<typeof useWaveform>;
